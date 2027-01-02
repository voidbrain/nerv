import { jobGitDirs, jobStartAgentsMd, toolDirs } from './coding-job.ts';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/**
 * B-375: the commands a coding job's agent may run (docs/decisions/coding-jobs.md, "Commands a job may run"). One
 * simple command, every path inside the worktree, and a command on the list; anything else is refused with the reason.
 */
export type JobCommandVerdict = { ok: true } | { ok: false; why: string };

/** The job rules: who commits, who pushes, which commands run; `packages` says how the job gets node_modules. */
const jobRules = (packages: string, install: string) =>
  'NERV job rules: work only in this worktree, the working directory. These rules replace what AGENTS.md and the ' +
  'prompt say about pushing, opening or updating a pull request and landing it: NERV does those. Read the ' +
  'procedure files the prompt names for your step, not a general list. For a source file over 400 lines run npm run code:map -- <path> and Read only the line ' +
  'ranges you need (offset and limit); Grep with files-only output first, then narrow. Search with the Grep and Glob ' +
  'tools only: grep, git grep, rg, find and node -e are refused. Commit your change (HEAD is detached: NERV moves the job branch to your last commit) with ' +
  'git add and git commit -m "…" when the checks pass. A line about AUTO_MERGE.lock after a commit is harmless: the commit landed; check with git log -1. git commit --only <file> and git commit <file> are refused (the sandbox stops their next-index lock file): git add only those files, git restore --staged any other, then git commit -m "…" with no file. Where the repository has docs/agents/repairs.md, the message of your last commit gives the eight lines of docs/agents/repairs.md when the change repairs something (a finished step of a B- record always does), else "No repair: <what it is>": the pull request is refused without them. Never push and never open a pull request: NERV pushes the ' +
  'branch and opens the PR after the owner approves. ' +
  packages +
  ' Run npm run format before your first npm run ' +
  'check:fast. Bash runs one simple command at a time, no &&, ;, |, ' +
  'redirection, $ or globs, and only: npm test, npm run <script>, ' +
  install +
  'node <file>, node --test <files>, and git ' +
  "status, diff, add, commit, log, show, restore, rm, mv, ls-files, rev-parse. npx is refused: run the repository's checks " +
  'through its own npm scripts (npm run <script>, the names in package.json). Browser and e2e tests run in CI only: ' +
  "do not run them in a job (no browser starts in its sandbox); the PR's CI runs them. If the step needs an npm " +
  'package the repository does not have, or a newer version of one it has, do not edit package.json or the lockfile: stop and end your final reply ' +
  'with one line, NERV-PACKAGE-REQUEST {"name":"<package>","version":"<exact version, 1.2.3>","dev":<true|false>,' +
  '"why":"<one sentence>"}. NERV decides, installs it on this branch and starts you again. Where docs/agents/repairs.md exists, ' +
  'the note of a repair answers its eight lines; for any other change the commit message says "No repair: <what it is>".';

/** The rules a Claude job gets with its system prompt. */
export const JOB_RULES = jobRules(
  'The worktree starts without node_modules: run npm ci --offline --ignore-scripts before the first npm test or npm run.',
  'npm ci --offline --ignore-scripts, ',
);

/** B-493-T07: an agy job's rules: its sandbox closes npm's cache, so NERV installs the packages (src/agy-packages.ts). */
export const AGY_JOB_RULES =
  jobRules('NERV has installed the packages in node_modules: you cannot install any.', '') +
  ' Every command runs inside your sandbox: never set BypassSandbox and never ask to leave it, because one such request ' +
  'ends the job. When a command cannot run inside it, go on without it and say in your final reply which command and why.';

/** B-523-T01: what a job is told when NERV cannot put AGENTS.md in its prompt (agy always, B-493-T08). */
export const READ_AGENTS_FIRST =
  'Read AGENTS.md in the working directory before anything else: its rules hold except where the job rules above replace them.';

/**
 * An agy job's prompt: agy has no system prompt flag, so the job rules lead it. B-523-T01: whether agy loads AGENTS.md is
 * unverified (B-493-T08), so it is told to read it first.
 */
export const agyPrompt = (prompt: string) => `${AGY_JOB_RULES}\n\n${READ_AGENTS_FIRST}\n\n${prompt}`;

/** B-523-T01: the most of AGENTS.md a job's system prompt carries. */
export const AGENTS_MD_MAX = 32_000;

/**
 * B-523-T01: the job rules, then AGENTS.md as committed at the start of the job running in `worktree`. A Claude job
 * loads no setting sources (B-385), so neither CLAUDE.md nor AGENTS.md reaches it otherwise; it is never read from the
 * worktree the job edits. When git names no start commit or no regular AGENTS.md there, the job is told to read it
 * (READ_AGENTS_FIRST); no job running there adds nothing; a long one is cut with a marker.
 */
export function jobSystemRules(worktree: string): string {
  let text = jobStartAgentsMd(worktree);
  if (text === undefined) return JOB_RULES;
  // Re-review of #2344: no start commit or no AGENTS.md there: the job reads it itself, never goes without rules.
  if (!text) return `${JOB_RULES}\n\n${READ_AGENTS_FIRST}`;
  if (text.length > AGENTS_MD_MAX)
    text = `${text.slice(0, AGENTS_MD_MAX)}\n\n[AGENTS.md truncated at ${AGENTS_MD_MAX} characters: read the rest in the file]`;
  return `${JOB_RULES}\n\nThe repository's AGENTS.md as the job started (its rules hold except where the job rules above replace them):\n\n${text}`;
}

const WORD = /^[A-Za-z0-9_@%+=:,./^-]+$/;

/** Splits a command into words; undefined when any character outside quotes is not a plain word character. */
export function splitSimpleCommand(command: string): string[] | undefined {
  const words: string[] = [];
  let i = 0;
  while (i < command.length) {
    while (command[i] === ' ' || command[i] === '\t') i++;
    if (i >= command.length) break;
    let word = '';
    let bare = '';
    while (i < command.length && command[i] !== ' ' && command[i] !== '\t') {
      const c = command[i]!;
      if (c === "'" || c === '"') {
        const end = command.indexOf(c, i + 1);
        if (end < 0) return undefined;
        const inner = command.slice(i + 1, end);
        if (c === '"' && /[$`\\!]/.test(inner)) return undefined;
        word += inner;
        i = end + 1;
      } else {
        bare += c;
        word += c;
        i++;
      }
    }
    if (bare && !WORD.test(bare)) return undefined;
    words.push(word);
  }
  return words;
}

/** The real path of `path`'s nearest existing ancestor and the rest of it: a symbolic link cannot lead elsewhere. */
function realish(path: string): string {
  let head = path;
  let rest = '';
  while (!existsSync(head) && dirname(head) !== head) {
    rest = rest ? `${head.slice(dirname(head).length + 1)}/${rest}` : head.slice(dirname(head).length + 1);
    head = dirname(head);
  }
  return resolve(realpathSync.native(head), rest);
}

/** Whether `path`, from the worktree, stays in it, links resolved. */
export function insideWorktree(worktree: string, path: string): boolean {
  try {
    const root = realish(resolve(worktree));
    const rel = relative(root, realish(resolve(worktree, path)));
    return !rel.startsWith('..') && !isAbsolute(rel);
  } catch {
    return false;
  }
}

const GIT_LOCAL = new Set([
  'status',
  'diff',
  'add',
  'commit',
  'log',
  'show',
  'restore',
  'rm',
  'mv',
  'ls-files',
  'rev-parse',
]);
/** git options that run another program, sign with one, or write a file of their own choosing. */
const GIT_REFUSED_LONG = ['--ext-diff', '--textconv', '--gpg-sign', '--output', '--template', '--exec'];
/** git takes a long option by any unambiguous prefix (`--templ`), and `-S` inside a cluster of short ones (`-qS`). */
const gitRefused = (a: string) =>
  a.startsWith('--')
    ? a.length > 2 && GIT_REFUSED_LONG.some((o) => o.startsWith(a.split('=')[0]!))
    : /^-[A-Za-z]*S/.test(a);

/** npm reads config flags anywhere before `--`: none may pass (`--registry`, `--script-shell`, `--prefix`, …). */
const npmFlags = (args: string[]) => {
  const end = args.indexOf('--');
  return (end < 0 ? args : args.slice(0, end)).some((a) => a.startsWith('-'));
};

function listed(words: string[]): string | undefined {
  const [cmd, sub, ...rest] = words;
  if (cmd === 'npm') {
    if ((sub === 'test' || (sub === 'run' && rest.length > 0 && !rest[0]!.startsWith('-'))) && !npmFlags(rest))
      return undefined;
    // B-473: an approved package's install scripts (F-228) never run in the job sandbox.
    if (sub === 'ci' && rest.join(' ') === '--offline --ignore-scripts') return undefined;
    return 'npm runs only test, run <script> (no npm options) and ci --offline --ignore-scripts in a job';
  }
  if (cmd === 'node') {
    // Node options run code without a file (--import=data:…, -r, --inspect): only --test and plain files pass.
    const files = sub === '--test' ? rest : [];
    if (sub === '--test' ? files.every((a) => !a.startsWith('-')) : sub !== undefined && !sub.startsWith('-'))
      return undefined;
    return 'node runs a file in the worktree, or --test with test files, and takes no options in a job';
  }
  if (cmd === 'git') {
    if (!sub || !GIT_LOCAL.has(sub))
      return `git ${sub ?? ''} is not allowed in a job: only local status, diff, add, commit, log, show, restore, rm, mv, ls-files, rev-parse; NERV pushes`;
    const bad = rest.find(gitRefused);
    return bad ? `git ${bad} is not allowed in a job` : undefined;
  }
  if (cmd === 'npx')
    return "npx is not allowed in a job: run the check through the repository's npm scripts, npm run <script> (see package.json)";
  return `${cmd ?? 'that'} is not on a job's command list`;
}

/**
 * B-524: NERV makes a job's worktree with `git worktree add` and installs nothing, so a check run before the job's own
 * `npm ci` fails on the first package it imports, with that package's name. A lockfile listing no package needs no install.
 */
function needsInstall(worktree: string): boolean {
  if (existsSync(join(worktree, 'node_modules'))) return false;
  try {
    const lock = JSON.parse(readFileSync(join(worktree, 'package-lock.json'), 'utf8')) as { packages?: object };
    return Object.keys(lock.packages ?? {}).some((k) => k !== '');
  } catch {
    return false;
  }
}

export function jobCommandVerdict(command: string, worktree: string): JobCommandVerdict {
  const words = splitSimpleCommand(command);
  if (!words || words.length === 0)
    return {
      ok: false,
      why: 'A job runs one simple command: no &&, ;, |, redirection, $, globs, ~ or unclosed quotes.',
    };
  for (const word of words) {
    // `--flag=value` and attached short values (`-F../x`, `-qO/etc/hosts`) are checked from where the path starts.
    const value = /^--[A-Za-z0-9-]+=/.test(word)
      ? word.slice(word.indexOf('=') + 1)
      : /^-[^-]/.test(word) && /[./]/.test(word)
        ? word.slice(word.search(/[./]/))
        : word;
    if ((value.includes('/') || value === '..') && !insideWorktree(worktree, value))
      return { ok: false, why: `${value} is outside the job's worktree.` };
  }
  const why = listed(words);
  if (why) return { ok: false, why: `${why}.` };
  if (words[0] === 'npm' && words[1] !== 'ci' && needsInstall(worktree))
    return {
      ok: false,
      why: 'This worktree has no node_modules yet: run npm ci --offline --ignore-scripts first, then run this again.',
    };
  return { ok: true };
}

/** A path as the sandbox matches it: links resolved where it exists (the sandbox follows none). */
const real = (p: string) => (existsSync(p) ? realpathSync(p) : resolve(p));

/** Whether `a` is `b` or lies inside it. */
const within = (a: string, b: string) => {
  const rel = relative(b, a);
  return !rel.startsWith('..') && !isAbsolute(rel);
};

/**
 * What a job's code may never read, even through the allow list: NERV's data home (its admin token, keys and database:
 * with them a job could call NERV's loopback API as the owner) and the owner's own credentials. B-375 denied exactly
 * these; B-378-T02 denies the whole home folder and keeps them out of every path it allows again.
 */
function protectedPaths(env: NodeJS.ProcessEnv): string[] {
  const home = env.HOME;
  const nerv = env.NERV_HOME ?? env.NODO_HOME;
  return [
    ...(nerv ? [real(nerv)] : []),
    ...(home
      ? [
          ...['.nerv', '.nodo', '.nerv-app', '.nerv-lifecycle', '.ssh', '.gnupg', '.aws', '.config/gh', '.netrc'],
          '.claude/.credentials.json',
        ].map((p) => real(join(home, p)))
      : []),
  ];
}

/**
 * B-378-T02 (docs/design/B-378-T01.md, "Reads"): the home folder is denied whole (and NERV's data home when it lives
 * elsewhere); inside it a job's code reads again only its worktree and Git directory (added by `jobSandbox`) and what its
 * toolchain needs, each with its reason:
 * - the Node install that runs the job, its `bin` and `lib/node_modules` only (`node` and `npm`; under the home folder
 *   with nvm, Volta or fnm): never the whole prefix, which can be a generic folder such as `~/.local`;
 * - the npm cache, `~/.npm`, which `npm ci --offline` reads;
 * - the tool folders on the job's PATH and `toolDirs` that lie under the home folder (`~/.local/bin`, …);
 * - the owner's global Git config, `~/.gitconfig` and `~/.config/git/config` (the files only): git stops on a config
 *   file it cannot read ("unable to access … Operation not permitted", B-378-T02's real test), and a commit takes its
 *   author from there. `~/.git-credentials` and `~/.config/git/credentials` stay denied.
 * Each must exist and is resolved to its real path; a missing entry or a dangling link is dropped, never allowed
 * unresolved. None of them may be the home folder, hold a protected path or lie inside one: such an entry is dropped,
 * so the job fails visibly instead of reading NERV's data or the owner's keys.
 */
export function jobToolchainReads(
  env: NodeJS.ProcessEnv,
  dirs: readonly string[],
  execPath = process.execPath,
): string[] {
  const home = env.HOME ? real(env.HOME) : undefined;
  if (!home) return [];
  const prefix = dirname(dirname(real(execPath)));
  const node = [join(prefix, 'bin'), join(prefix, 'lib', 'node_modules')];
  const onPath = (env.PATH ?? '').split(delimiter).filter((d) => isAbsolute(d));
  const guarded = protectedPaths(env);
  const out: string[] = [];
  const gitConfig = [join(home, '.gitconfig'), join(home, '.config', 'git', 'config')];
  for (const p of [...node, join(home, '.npm'), ...onPath, ...dirs, ...gitConfig]
    .filter((p) => existsSync(p))
    .map((p) => realpathSync(p))) {
    if (!within(p, home) || p === home || out.includes(p)) continue;
    if (guarded.some((g) => within(p, g) || within(g, p))) continue;
    out.push(p);
  }
  return out;
}

/**
 * B-375: Claude Code's own sandbox for every Bash command of a job, so the code a command runs (tests and scripts the
 * agent wrote) is confined too: no network but loopback (tests bind it), writes only in the worktree and its Git
 * directory, never the Git hooks or config, no reads in the home folder but the worktree and the toolchain (B-378-T02),
 * and no command outside the sandbox. The CLI refuses to start when the sandbox cannot run.
 */
export function jobSandbox(worktree: string, env: NodeJS.ProcessEnv = process.env) {
  const root = real(worktree);
  // B-390: in the Git folder, only what a commit in this worktree writes.
  const git = jobGitWrites(root);
  const allowWrite = [root, ...(git?.allow ?? [])];
  const denyWrite = git ? jobGitDenied(git) : [];
  const nerv = env.NERV_HOME ?? env.NODO_HOME;
  const denyRead = [...(env.HOME ? [real(env.HOME)] : []), ...(nerv ? [real(nerv)] : [])];
  // B-378-T02, B-390-T02: the worktree and, of its Git folders, only what a commit reads (see `jobGitReads`), then the
  // toolchain.
  const allowRead = [root, ...(git ? jobGitReads(git, env) : []), ...jobToolchainReads(env, toolDirs(env.HOME))];
  return {
    enabled: true,
    failIfUnavailable: true,
    allowUnsandboxedCommands: false,
    autoAllowBashIfSandboxed: false,
    network: { allowedDomains: [] as string[], strictAllowlist: true, allowLocalBinding: true },
    filesystem: { allowWrite, denyWrite, denyRead, allowRead },
  };
}

/**
 * B-390-T02: what git reads in the repository's common Git folder for a job's `status`, `diff`, `log` and `commit`: the
 * shared objects (alternates), refs, packed-refs, config and `info` (exclude rules), plus the job's own run folder.
 * Never the rest: another job's admin folder (its index and unadopted objects), hooks or the owner's index. A path that
 * is, holds or lies inside a protected path (NERV's data home, credentials) is dropped.
 */
function jobGitReads(git: { common: string; run: string }, env: NodeJS.ProcessEnv): string[] {
  const guarded = protectedPaths(env);
  return [git.run, ...['objects', 'refs', 'packed-refs', 'config', 'info'].map((f) => join(git.common, f))].filter(
    (p) => !guarded.some((g) => within(p, g) || within(g, p)),
  );
}

/**
 * B-390, B-392: what `git add` and `git commit` in the job's own worktree write, all in its run folder (B-452-T03,
 * `openJobRun`): its index, its HEAD (detached: NERV moves the job's branch after the run, `adoptJobCommits`) with its
 * log, and its objects (`jobGitEnv`). Nothing in its registered admin folder or the rest of the shared Git
 * folder: no object or ref there, made before the run or during it, is the job's to change. Found from the coding-job
 * layout, never by running git in a worktree the job may have written. A folder that is no Git worktree gets no Git
 * writes; a linked worktree outside the layout is refused, since Claude Code would let it write all of `.git` (see
 * `jobGitDenied`).
 */
function jobGitWrites(root: string): { common: string; run: string; allow: string[] } | undefined {
  if (!existsSync(join(root, '.git'))) return undefined;
  const { common, run } = jobGitDirs(root);
  // Claude Code allows a linked worktree's Git folder from its `.git` file, which the job can rewrite between runs.
  const named = /^gitdir: (.+)$/m.exec(readFileSync(join(root, '.git'), 'utf8'))?.[1];
  if (!named || !existsSync(resolve(root, named)) || realpathSync.native(resolve(root, named)) !== run)
    throw new Error(`${root}/.git file does not name its own run folder ${run}: the job may have rewritten it.`);
  const allow = ['index', 'index.lock', 'HEAD', 'HEAD.lock', 'ORIG_HEAD', 'COMMIT_EDITMSG', 'logs', 'objects'].map(
    (f) => join(run, f),
  );
  return { common, run, allow };
}

/**
 * B-392: the job's own objects, kept apart from the repository's, which it reads as alternates. NERV copies them into
 * the repository after the run, each object checked against its name (`adoptJobCommits`). B-452: with
 * `maintenance.auto=false` and `gc.auto=0`, so the job's git never packs them, which NERV refuses: a commit's
 * `git maintenance run --auto` repacks past the loose-object threshold even with `gc.auto=0` (git 2.54).
 * B-452-T05: `rerere.enabled=false`: git turns it on by itself where the repository has an `rr-cache` folder, and its
 * `MERGE_RR.lock`, which the sandbox refuses, ended a commit that had landed with 128.
 */
export function jobGitEnv(worktree: string): Record<string, string> {
  const root = existsSync(worktree) ? realpathSync.native(worktree) : resolve(worktree);
  if (!existsSync(join(root, '.git'))) return {};
  const { common, run } = jobGitDirs(root);
  return {
    GIT_OBJECT_DIRECTORY: join(run, 'objects'),
    GIT_ALTERNATE_OBJECT_DIRECTORIES: join(common, 'objects'),
    GIT_CONFIG_COUNT: '3',
    GIT_CONFIG_KEY_0: 'maintenance.auto',
    GIT_CONFIG_VALUE_0: 'false',
    GIT_CONFIG_KEY_1: 'gc.auto',
    GIT_CONFIG_VALUE_1: '0',
    GIT_CONFIG_KEY_2: 'rerere.enabled',
    GIT_CONFIG_VALUE_2: 'false',
  };
}

/**
 * Names git reads for config, code, another Git folder, more objects or a command in progress: refused in the common
 * Git folder and the job's run folder even before they exist (a new name elsewhere is only data).
 */
const GIT_POINTERS = {
  common: [
    'commondir',
    'config',
    'config.worktree',
    'hooks',
    'info',
    'modules',
    'shallow',
    'packed-refs',
    'HEAD',
    'index',
  ]
    .concat([
      'FETCH_HEAD',
      'MERGE_HEAD',
      'MERGE_MSG',
      'CHERRY_PICK_HEAD',
      'REVERT_HEAD',
      'rebase-merge',
      'rebase-apply',
    ])
    .concat(['sequencer', 'remotes', 'branches'])
    // B-392 design review: recorded resolutions git replays into the owner's merges, and Git LFS content.
    .concat(['rr-cache', 'lfs']),
  run: ['commondir', 'config', 'config.worktree', 'gitdir', 'reftable', join('objects', 'info')],
};

/**
 * B-390: Claude Code itself lets a command in a linked worktree write the repository's whole common Git folder (checked
 * 2026-12-14), so allowing less is not enough: every entry of each folder on the way to an allowed path that is not on
 * that way is refused (the shared `objects` and `refs` among them), and so are the pointer files above when they do not
 * exist yet. Denials win over allowances.
 */
function jobGitDenied(git: { common: string; run: string; allow: string[] }): string[] {
  const { common, run, allow } = git;
  const onTheWay = (p: string) => allow.some((a) => a === p || a.startsWith(p + sep));
  const folders = new Set(allow.flatMap((a) => ancestorsWithin(common, a)));
  const deny = new Set([
    ...GIT_POINTERS.common.map((f) => join(common, f)),
    ...GIT_POINTERS.run.map((f) => join(run, f)),
  ]);
  for (const folder of folders)
    for (const entry of existsSync(folder) ? readdirSync(folder) : []) {
      const p = join(folder, entry);
      if (!onTheWay(p)) deny.add(p);
    }
  return [...deny].filter((p) => !onTheWay(p));
}

/** The folders from `top` down to the parent of `path`. */
function ancestorsWithin(top: string, path: string): string[] {
  const out: string[] = [];
  for (let d = dirname(path); d.startsWith(top); d = dirname(d)) out.push(d);
  return out;
}

/** B-377: the read tools a job has; each is kept inside the worktree by a hook, whatever allow rules exist. */
export const READ_TOOLS = ['Read', 'Glob', 'Grep'] as const;

/** A path or glob pattern that leaves the worktree: absolute, from the home folder, or climbing out with "..". */
const leaves = (worktree: string, value: string) =>
  value.startsWith('~') || value.split(/[\\/]/).includes('..') || !insideWorktree(worktree, value);

/** B-377: whether a Read, Glob or Grep call stays inside the worktree: its path, and a glob's pattern. */
export function jobReadVerdict(tool: string, input: Record<string, unknown>, worktree: string): JobCommandVerdict {
  const paths: unknown[] =
    tool === 'Read'
      ? [input.file_path]
      : tool === 'Glob'
        ? [input.path ?? '.', input.pattern]
        : tool === 'Grep'
          ? [input.path ?? '.', ...(input.glob === undefined ? [] : [input.glob])]
          : [];
  if (!paths.length) return { ok: false, why: `${tool} is not a read tool of a NERV job.` };
  for (const p of paths) {
    if (typeof p !== 'string' || !p) return { ok: false, why: `${tool} names no path.` };
    if (leaves(worktree, p)) return { ok: false, why: `${p} is outside the job's worktree.` };
  }
  return { ok: true };
}

/** B-377: the `PreToolUse` decision for a Read, Glob or Grep call. */
export function jobReadHookOutput(tool: unknown, input: unknown, worktree: string) {
  const v = jobReadVerdict(
    String(tool),
    input && typeof input === 'object' ? (input as Record<string, unknown>) : {},
    worktree,
  );
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse' as const,
      permissionDecision: v.ok ? ('allow' as const) : ('deny' as const),
      permissionDecisionReason: v.ok ? 'Inside the job worktree.' : v.why,
    },
  };
}

/**
 * B-561: the tools of the `claude` CLI that start a helper agent, or a prompt later; `Task` is Agent's name before Claude
 * Code 2.1.63.
 */
export const HELPER_TOOLS = ['Agent', 'Task', 'Workflow', 'Skill', 'CronCreate', 'ScheduleWakeup'] as const;

/**
 * B-561 (owner 2026-12-22): the `PreToolUse` decision for a helper: only Explore, the search helper, starts. An
 * allow-list, so a new built-in, project or plugin type stays refused. Workflow starts helpers of its own, and so do some
 * built-in skills (code-review, review), with no Agent call; a Skill call does not say which, so every skill is refused.
 * Explore may name no model: the ledger files its cost under the job's own.
 */
export function jobHelperHookOutput(tool: unknown, input: unknown) {
  const call = (tool === 'Agent' || tool === 'Task' ? input : null) as {
    subagent_type?: unknown;
    model?: unknown;
  } | null;
  const explore = call?.subagent_type === 'Explore';
  const ok = explore && call.model === undefined;
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse' as const,
      permissionDecision: ok ? ('allow' as const) : ('deny' as const),
      permissionDecisionReason: ok
        ? 'Explore, the search helper.'
        : tool === 'Skill'
          ? 'Skills cannot run in a NERV job, since some start a helper of their own: do this work yourself.'
          : tool === 'CronCreate' || tool === 'ScheduleWakeup'
            ? 'A NERV job schedules nothing for later: do this work now.'
            : explore
              ? 'In a NERV job Explore runs without a model of its own: start it again without a model.'
              : 'A NERV job starts only the Explore helper (Agent with subagent_type Explore): do this work yourself.',
    },
  };
}

/** The `PreToolUse` decision for a Bash call, in the shape Claude Code reads from a hook. */
export function jobHookOutput(command: unknown, worktree: string) {
  const v =
    typeof command === 'string' ? jobCommandVerdict(command, worktree) : { ok: false as const, why: 'No command.' };
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse' as const,
      permissionDecision: v.ok ? ('allow' as const) : ('deny' as const),
      permissionDecisionReason: v.ok ? 'On the NERV job command list.' : v.why,
    },
  };
}

/** The `--settings` a `claude` CLI job gets: the same check as a command hook, and the same sandbox (B-375). */
export function jobCliSettings(worktree: string): string {
  const hook = join(import.meta.dirname, 'job-command-hook.ts');
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  return JSON.stringify({
    hooks: {
      PreToolUse: [
        {
          matcher: 'Bash',
          hooks: [{ type: 'command', command: `${q(process.execPath)} ${q(hook)} ${q(worktree)}`, onFailure: 'block' }],
        },
        // B-377: the same hook keeps Read, Glob and Grep inside the worktree.
        {
          matcher: READ_TOOLS.join('|'),
          hooks: [{ type: 'command', command: `${q(process.execPath)} ${q(hook)} ${q(worktree)}`, onFailure: 'block' }],
        },
        // B-561: and starts no helper but Explore, now or later.
        {
          matcher: HELPER_TOOLS.join('|'),
          hooks: [{ type: 'command', command: `${q(process.execPath)} ${q(hook)} ${q(worktree)}`, onFailure: 'block' }],
        },
      ],
    },
    sandbox: jobSandbox(worktree),
  });
}
