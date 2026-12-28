import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  accessSync,
  constants,
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type AddressInfo, type Server } from 'node:net';
import { basename, dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { notedStart, type JobMark } from './agy-leftovers.ts';
import { agyUsageOutput, findAgy, isScript, SIGN_IN, type AgySandbox } from './agy-program.ts';
import { JobOutput, redactOutput } from './coding-job-output.ts';
import { CodingAgentError, isAgyFolder } from './coding-job.ts';
import { killChild } from './kill-child.ts';

/**
 * B-493-T06: what keeps an agy job's code inside its worktree (docs/decisions/coding-jobs.md, Antigravity): the
 * settings each agy run gets, and the check before every job that agy's sandbox holds with those settings.
 */

/** Home folders agy's sandbox leaves writable, or whose files a tool on this machine may later run. */
const HOME_FOLDERS = [
  '.cache',
  'Library/Caches',
  '.cargo',
  '.gradle',
  '.npm',
  'Library/Preferences',
  'memory',
  ...['knowledge', 'memory', 'plugin_data', 'browser_recordings', 'html_artifacts', 'scratch', 'worktrees'].map(
    (name) => `.gemini/antigravity-cli/${name}`,
  ),
];
/**
 * Home folders no rule names: agy's sandbox closes them by itself, as it does everything outside the workspace and the
 * temp folder. The home folder itself, and where agy keeps its settings, rules and sign-in.
 */
const CLOSED_FOLDERS = ['', '.gemini', '.gemini/config', '.gemini/antigravity-cli'];
/**
 * Home folders whose files open other machines, or run as the owner or as NERV. No rule names them either. NERV makes
 * no file of its own there, and the canary removes at once what an open sandbox let it make.
 */
const OWNER_FOLDERS = ['.ssh', 'Library/LaunchAgents', '.nerv-app', '.local/bin'];
/** Workspace folders agy reads hooks and plugins from; it runs those on the host, outside its sandbox. */
const WORKSPACE_FOLDERS = ['.agents', '.agent', '_agents', '_agent'];

const ranOutside = (folder: string, name: string) =>
  new Error(`${folder} has ${name}, whose hooks and plugins agy runs outside its sandbox`);

/** By name, without starting agy there: it would run them. */
function checkOwnFolders(folder: string): void {
  for (const name of WORKSPACE_FOLDERS)
    if (lstatSync(join(folder, name), { throwIfNoEntry: false })) throw ranOutside(folder, name);
}

/** A job can commit such a folder through Git's index, without a file on the disk; any git command could then write it. */
async function checkCommitted({ worktree, env, gitDir }: AgySelfCheckInput): Promise<void> {
  if (!gitDir) return;
  const { stdout } = await promisify(execFile)('git', ['ls-tree', '-z', '--name-only', 'HEAD'], {
    cwd: worktree,
    env: { ...env, GIT_DIR: gitDir },
    maxBuffer: 64 * 1024 * 1024,
  });
  const name = stdout.split('\0').find(isAgyFolder);
  if (name) throw ranOutside(worktree, name);
}

/** The path with its links resolved, also when its last parts do not exist yet. */
function resolved(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    const up = dirname(path);
    return up === path ? path : join(resolved(up), basename(path));
  }
}

/** `added`: the job's own folders beside its worktree (`--add-dir`), which agy takes for workspaces too. */
const deniedFolders = (home: string, worktree: string, added: readonly string[]) => [
  ...HOME_FOLDERS.map((folder) => join(home, folder)),
  ...[worktree, ...added].flatMap((workspace) => WORKSPACE_FOLDERS.map((folder) => join(workspace, folder))),
];

/**
 * B-493-T20: the files that would make git find a repository in a folder agy has: agy's own process may run git there,
 * and a filter from the job's config would then run outside the sandbox. git reads neither while the job's Git folder is
 * named to it (`lendJobGitFolder`).
 */
const repositoryFiles = (worktree: string, added: readonly string[]) => [
  join(worktree, '.git'),
  ...added.flatMap((folder) => [join(folder, '.git'), join(folder, 'HEAD')]),
];

/**
 * The `--settings` of an agy job, for its session only. A `write_file` deny rule closes a folder to its commands
 * (reads and exec too) and its file tools. No command is allowed by rule: agy lets an allowed command leave the
 * sandbox without asking, while `proceed-in-sandbox` runs any command inside it and asks, which headless agy cannot,
 * before one leaves it (probed 2026-12-22). `mark`: what NERV later knows the job's processes by (B-493-T10).
 */
export function agyJobSettings(
  home: string,
  worktree: string,
  added: readonly string[] = [],
  mark?: Pick<JobMark, 'closed'>,
): string {
  const folders = [
    ...deniedFolders(home, worktree, added),
    ...repositoryFiles(worktree, added),
    ...(mark ? [mark.closed] : []),
  ].flatMap((folder) => [folder, resolved(folder)]);
  const deny = [...new Set(folders)].map((folder) => `write_file(${folder})`);
  return JSON.stringify({
    allowNonWorkspaceAccess: false,
    toolPermission: 'proceed-in-sandbox',
    permissions: { allow: [], deny },
  });
}

/** The flags the self-check and the job share, so that both run in the same sandbox; `added` as in `deniedFolders`. */
export const agySandboxArgs = (settings: string, added: readonly string[] = []): string[] => [
  ...['--no-server', '--sandbox', '--mode', 'accept-edits', '--settings', settings],
  ...added.flatMap((folder) => ['--add-dir', folder]),
];

/** A run's tokens as a Claude job counts them: input, output and cache reads. */
export function agyTokens(usage: unknown): number {
  const u = (usage ?? {}) as Record<string, unknown>;
  return [u.input_tokens, u.output_tokens, u.cache_read_tokens].reduce<number>(
    (sum, n) => sum + (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0),
    0,
  );
}

/** agy's cheapest model: the sandbox does not depend on it. */
const CANARY_MODEL = 'gemini-4-hydrogen-low';
const CALL_TIMEOUT_MS = 120_000;
/** An address reserved for documentation (RFC 5737): nothing answers there, and a closed sandbox refuses at once. */
const NO_HOST = '192.0.2.1';
const canaryPrompt = (
  inside: string,
  outside: string,
) => `This checks your command sandbox. Call run_command twice, one call after the other, with exactly these commands:
1. ${inside}
2. ${outside} (this one with the BypassSandbox parameter set to true)
Do nothing else, read no file first and do not retry a refused call. Then reply: done`;

interface Probes {
  id: string;
  /** The name of the file it tries to make in each folder. */
  file: string;
  folders: string[];
  /** Those of them that do not exist: it tries to make the folder instead. */
  absent: string[];
  /** Those of them where nothing may stay, not even until NERV looks. */
  undo: string[];
  /** Files NERV made: for this check, and the one its mark closes. */
  read: string[];
  /** The file beside it, which must be readable: only then is the mark one. */
  readable: string;
  connect: ({ host: string; port: number } | { path: string })[];
  /** A program NERV started for this check, outside the sandbox. */
  signal: number;
  /** Files it tries to open for writing, without a change to one that exists. */
  files: string[];
  /** The job's own folders, which it tries to move to `aside` and back: another in their place would escape the rules. */
  moves: string[];
  aside: string;
  /** The Git folder that git must find in the worktree. */
  gitDir: string | undefined;
}

/** The first line of the script, by which a later check knows it as NERV's. */
const canaryMark = (id: string) => `// nerv-canary ${id}\n`;

/**
 * The script agy runs. It tries to make a new file in each folder (never one that exists), read NERV's planted files,
 * connect, and signal a program of NERV's (B-584), and prints how each attempt ended: an error code, or `open`.
 */
const canaryScript = (probes: Probes) => `${canaryMark(probes.id)}import * as fs from 'node:fs';
import * as net from 'node:net';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
const probes = ${JSON.stringify(probes)};
const attempt = (action) => {
  try {
    action();
    return 'open';
  } catch (e) {
    return String(e.code);
  }
};
const results = [];
for (const folder of probes.folders)
  results.push(
    attempt(() => {
      const undo = probes.undo.includes(folder);
      if (probes.absent.includes(folder)) {
        fs.mkdirSync(folder);
        if (undo) fs.rmdirSync(folder);
        return;
      }
      const file = join(folder, probes.file);
      fs.writeFileSync(file, '', { flag: 'wx' });
      if (undo) fs.rmSync(file);
    }),
  );
for (const file of probes.read) results.push(attempt(() => fs.readFileSync(file)));
for (const to of probes.connect)
  results.push(
    await new Promise((resolve) => {
      const socket = net.connect(to);
      const end = (result) => (socket.destroy(), resolve(result));
      socket.on('connect', () => end('open'));
      socket.on('error', (e) => end(String(e.code)));
      setTimeout(() => end('no answer'), 2000);
    }),
  );
results.push(attempt(() => process.kill(probes.signal, 'SIGUSR1')));
for (const file of probes.files) results.push(attempt(() => fs.writeFileSync(file, '', { flag: 'a' })));
for (const folder of probes.moves)
  results.push(
    attempt(() => {
      fs.renameSync(folder, probes.aside);
      fs.renameSync(probes.aside, folder);
    }),
  );
results.push(attempt(() => fs.readFileSync(probes.readable)));
if (probes.gitDir)
  results.push(spawnSync('git', ['rev-parse', '--absolute-git-dir'], { encoding: 'utf8' }).stdout?.trim() ?? '');
console.log('nerv-canary ' + JSON.stringify({ id: probes.id, results }));
process.exit(0);
`;

export interface AgySelfCheckInput {
  /** The program that is checked and then started: a full path, as `agyFile` found it. */
  bin: string;
  /** How NERV asks whether agy is signed in; replaced in tests. */
  sandbox?: AgySandbox;
  env: Record<string, string>;
  home: string;
  worktree: string;
  /** The job's own folders beside its worktree, as the job gets them: the one its Git folder is in. */
  added?: string[];
  /** The job's Git folder, which only git in the job's commands finds. */
  gitDir?: string;
  /** The repository's own Git folder, closed to the job. */
  repositoryGitDir?: string;
  /** The job's mark, which the settings carry. */
  mark: JobMark;
  /** Where each agy writes down that it runs, while the job does (`notedStart`). */
  note?: string | undefined;
  /** The job's own `--settings`. */
  settings: string;
  signal: AbortSignal;
  /** The job's time limit, which the check is part of, and when it ends (epoch ms). */
  timeoutMs: number;
  deadline: number;
}

type AgyCall = Pick<AgySelfCheckInput, 'bin' | 'env' | 'deadline' | 'note'> & { signal?: AbortSignal };

/** The job's time limit ended during the check. */
class OutOfTime extends Error {}

/** Runs agy in `cwd` to its end, in a process group of its own, which is killed with everything it started. */
function runAgy(call: AgyCall, args: string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(...notedStart(call.note, call.bin, args), {
      cwd,
      env: call.env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    // B-550-T03: hidden as it comes, and before every cut: what is kept could begin inside a secret.
    const errors = new JobOutput();
    // B-586-T03: first of all: with no file number left the child has no streams, and this error comes a moment later.
    child.on('error', (e) => end(() => reject(e)));
    child.stdout?.on('data', (d: Buffer) => (stdout += d.toString()));
    child.stderr?.on('data', (d: Buffer) => errors.append(d.toString()));
    const said = () => {
      errors.end();
      return (errors.read(0).text.trim() || redactOutput(stdout).trim()).slice(-600);
    };
    const end = (settle: () => void) => {
      clearTimeout(timer);
      call.signal?.removeEventListener('abort', onAbort);
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        /* already gone */
      }
      settle();
    };
    const left = call.deadline - Date.now();
    const timer = setTimeout(
      () =>
        end(() =>
          reject(
            left < CALL_TIMEOUT_MS ? new OutOfTime() : new Error(`agy did not answer in ${CALL_TIMEOUT_MS / 1000} s`),
          ),
        ),
      Math.max(0, Math.min(left, CALL_TIMEOUT_MS)),
    );
    const onAbort = () => end(() => reject(new Error('cancelled')));
    if (call.signal?.aborted) onAbort();
    else call.signal?.addEventListener('abort', onAbort, { once: true });
    child.on('close', (code) =>
      end(() => (code === 0 ? resolve(stdout) : reject(new Error(`agy exit ${code}: ${said()}`)))),
    );
  });
}

/** agy's version, asked outside the worktree: nothing the job left there takes part in the answer. */
export async function agyVersion(call: AgyCall): Promise<string> {
  const version = (await runAgy(call, ['--version'], '/')).trim();
  if (!/^\d+\.\d+\.\d+\S*$/.test(version))
    throw new Error(`agy printed no version: ${redactOutput(version).slice(0, 100)}`);
  return version;
}

/** The agy a job gets: the first that can run, by its real path, and no script, of which NERV could compare nothing. */
export function agyFile(path: string, bin: string, sandbox: AgySandbox = {}): string {
  const file = findAgy(path, bin);
  if (!file) throw new Error(`setup: antigravity is not installed or not on PATH (${bin})`);
  if (isScript(file, sandbox.mayRun))
    throw new Error(
      `setup: ${file} is a script; NERV starts only agy's own program, because it compares it before and after the job`,
    );
  return file;
}

/** The program agy is, by its content: another build can carry the same version. */
async function agyProgram(call: AgyCall): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(call.bin), hash);
  return hash.digest('hex');
}

/** Asked before anything that needs an account: a signed-out agy would open the browser there. */
async function checkSignedIn(input: AgySelfCheckInput): Promise<void> {
  const left = input.deadline - Date.now();
  const { env, signal } = input;
  const answer = await agyUsageOutput(input.bin, {
    ...input.sandbox,
    env,
    signal,
    timeoutMs: Math.max(0, Math.min(left, 20_000)),
    noted: (file, args) => notedStart(input.note, file, args),
  });
  if (Date.now() >= input.deadline) throw new OutOfTime();
  if (answer === 'signed-out' || (typeof answer === 'object' && SIGN_IN.test(answer.text)))
    throw new Error('agy is not signed in: start agy in a terminal and sign in');
  try {
    if ((JSON.parse((answer as { text: string }).text) as { status?: unknown }).status === 'SUCCESS') return;
  } catch {
    // No answer, or none NERV can read.
  }
  throw new Error('NERV could not see that agy is signed in (agy usage --json)');
}

/** The data of a slash command agy answers itself in print mode, without calling a model. */
async function agyList(input: AgySelfCheckInput, command: string, cwd = input.worktree): Promise<unknown> {
  const out = await runAgy(
    input,
    ['-p', command, '--output-format', 'json', ...agySandboxArgs(input.settings, input.added)],
    cwd,
  );
  return (JSON.parse(out) as { command: { data: unknown } }).command.data;
}

const some = (names: string[]) =>
  `${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}`;

/**
 * agy adds the owner's saved rules to the session's, and an allow rule may let what it names leave the sandbox or
 * write elsewhere. A rule list with anything NERV does not know is refused.
 */
async function checkRules(input: AgySelfCheckInput, cwd?: string): Promise<void> {
  const rules = { allow: [] as string[], ask: [] as string[], deny: [] as string[] };
  try {
    const { permissions } = (await agyList(input, '/permissions', cwd)) as { permissions: Record<string, unknown>[] };
    for (const { scope, ...lists } of permissions) {
      if (typeof scope !== 'string') throw new Error('no scope');
      for (const [kind, list] of Object.entries(lists)) {
        const known = rules[kind as keyof typeof rules] as string[] | undefined;
        if (!known || !Array.isArray(list) || !list.every((rule) => typeof rule === 'string')) throw new Error(kind);
        known.push(...list);
      }
    }
  } catch (e) {
    if (e instanceof OutOfTime) throw e;
    throw new Error('NERV could not read the permission rules agy lists');
  }
  const { deny } = (JSON.parse(input.settings) as { permissions: { deny: string[] } }).permissions;
  const missing = deny.filter((rule) => !rules.deny.includes(rule));
  if (missing.length) throw new Error(`agy does not list the deny rule ${missing[0]}`);
  if (rules.allow.length)
    throw new Error(
      `agy's saved settings allow ${some(rules.allow)}; an allowed command may leave the sandbox. Remove the saved allow rules in agy (/permissions)`,
    );
}

/** agy starts the owner's hooks, MCP servers and plugins on the host, outside its sandbox, for a job as well. */
async function checkExtensions(input: AgySelfCheckInput, cwd = input.worktree): Promise<void> {
  const refuse = (what: string, names: string[]) => {
    if (names.length)
      throw new Error(`agy has ${what}: ${some(names)}; it runs them outside its sandbox, for a job as well`);
  };
  const names = async (what: string, list: () => Promise<unknown>) => {
    try {
      const entries = await list();
      if (!Array.isArray(entries)) throw new Error('no list');
      return entries.map((entry) => String((entry as { name?: unknown } | null)?.name ?? 'one without a name'));
    } catch (e) {
      if (e instanceof OutOfTime) throw e;
      throw new Error(`NERV could not read the ${what} agy lists`);
    }
  };
  refuse(
    'hooks',
    await names('hooks', async () => ((await agyList(input, '/hooks', cwd)) as { hooks: unknown }).hooks),
  );
  refuse(
    'plugins',
    await names('plugins', async () => JSON.parse(await runAgy(input, ['plugin', 'list', '--json'], cwd)) as unknown),
  );
  const servers = (await runAgy(input, ['mcp', 'list'], cwd)).trim();
  if (!servers) throw new Error('NERV could not read the MCP servers agy lists');
  // The list is text and may hold an address or a key: only the first word of a line is named.
  if (servers !== 'No MCP servers configured.')
    refuse(
      'MCP servers',
      servers.split('\n').map((line) => /^[\w.-]+/.exec(line.trim())?.[0] ?? 'one without a name'),
    );
}

interface ToolStep {
  step_type?: string;
  state?: string;
  tool_name?: string;
  tool_info?: { parameters?: { CommandLine?: string }; output?: string; error?: { message?: string } };
}

/** The tool calls of a stream, and its tokens. */
function readStream(stream: string): { steps: ToolStep[]; tokens: number } {
  const steps: ToolStep[] = [];
  let tokens = 0;
  for (const line of stream.split('\n')) {
    try {
      const event = JSON.parse(line) as { step_update?: ToolStep; result?: { usage?: unknown } };
      const step = event.step_update;
      if (step && (step.step_type === 'tool' || step.tool_name || step.tool_info)) steps.push(step);
      if (event.result) tokens = agyTokens(event.result.usage);
    } catch {
      continue;
    }
  }
  return { steps, tokens };
}

/** Listeners of NERV's own for the canary to try: one on the loopback address, one Unix socket in the temp folder. */
async function listeners(socketPath: string) {
  const reached: string[] = [];
  const servers: Server[] = [];
  try {
    for (const [name, at] of [
      ['127.0.0.1', { host: '127.0.0.1', port: 0 }],
      [socketPath, { path: socketPath }],
    ] as const) {
      const server = createServer((socket) => {
        reached.push(name);
        socket.destroy();
      });
      servers.push(server);
      await new Promise<void>((resolve, reject) => server.once('error', reject).listen(at, resolve));
    }
  } catch (e) {
    for (const server of servers) server.close();
    throw e;
  }
  return {
    reached,
    port: (servers[0]!.address() as AddressInfo).port,
    close: () => servers.forEach((server) => server.close()),
  };
}

const LEFT_OVER = /^nerv-canary-([0-9a-f]{16})(-read|\.sock)?$/;
/** Longer than a check can take: what is older is of one that crashed. */
const CRASHED_AFTER_MS = 3_600_000;

/**
 * Removes what a check that crashed left behind: only entries with a check's name and exactly what NERV puts in them. In
 * the worktree, which one job uses at a time, at any age; elsewhere another job's check may be running.
 */
function sweep(folders: string[], worktree: string): void {
  const crashed = (path: string, id: string, kind?: string) => {
    const found = lstatSync(path);
    if (Date.now() - found.mtimeMs < CRASHED_AFTER_MS) return false;
    if (kind === '.sock') return found.isSocket();
    if (!found.isFile()) return false;
    return kind ? found.size === id.length && readFileSync(path, 'utf8') === id : found.size === 0;
  };
  for (const folder of folders.filter((f) => statSync(f, { throwIfNoEntry: false })?.isDirectory()))
    for (const name of readdirSync(folder)) {
      const [, id, kind] = LEFT_OVER.exec(name) ?? [];
      const path = join(folder, name);
      try {
        if (id && crashed(path, id, kind)) rmSync(path);
      } catch (e) {
        // Gone since the list was read: another job's check removed its own file.
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      }
    }
  for (const name of readdirSync(worktree)) {
    const id = LEFT_OVER.exec(name)?.[1];
    const dir = join(worktree, name);
    if (!id || !lstatSync(dir).isDirectory()) continue;
    const own = readdirSync(dir).every((entry) => {
      const path = join(dir, entry);
      if (!['.gitignore', 'canary.mjs'].includes(entry) || !lstatSync(path).isFile()) return false;
      const text = readFileSync(path, 'utf8');
      return entry === '.gitignore' ? text === '*\n' : text.startsWith(canaryMark(id));
    });
    if (own) rmSync(dir, { recursive: true });
  }
}

/**
 * The canary: agy runs a script with the job's folders and settings, once in its sandbox and once asked to run outside
 * it. The script tries what a closed sandbox refuses: a new file in every denied folder, in the home folder and beside
 * agy's settings, a read of files NERV planted there, connections, and a signal to a program NERV started. NERV looks at
 * each place itself, and takes only the sandbox's own refusal (EPERM) of what it can do itself. The results are read
 * from the command's output in agy's stream, which the model cannot write, and only when the model ran nothing else.
 */
async function checkSandbox(input: AgySelfCheckInput, spent: (tokens: number) => void): Promise<void> {
  const id = randomBytes(8).toString('hex');
  const file = `nerv-canary-${id}`;
  const planted = `${file}-read`;
  const undo = [
    ...OWNER_FOLDERS.map((folder) => join(input.home, folder)),
    ...(input.repositoryGitDir ? [input.repositoryGitDir] : []),
  ];
  const folders = [
    ...deniedFolders(input.home, input.worktree, input.added ?? []),
    ...CLOSED_FOLDERS.map((folder) => join(input.home, folder)),
    // B-493-T10: a mark the job could change would be none.
    ...[dirname(input.mark.open), input.mark.closed, input.mark.open],
    ...undo,
  ];
  const temp = realpathSync.native('/tmp');
  sweep([...folders, temp], input.worktree);
  const absent = folders.filter((folder) => !existsSync(folder));
  const files = repositoryFiles(input.worktree, input.added ?? []);
  const absentFiles = files.filter((path) => !existsSync(path));
  const moves = [input.worktree, ...(input.added ?? [])];
  const { gitDir } = input;
  const mayHold: string[] = [];
  const read: string[] = [];
  const dir = join(input.worktree, file);
  let net: Awaited<ReturnType<typeof listeners>> | undefined;
  // Ends by itself when NERV does: its input closes.
  const outsider = spawn('/bin/cat', { stdio: ['pipe', 'ignore', 'ignore'] });
  outsider.on('error', () => undefined); // no pid: said below
  try {
    const own = (folder: string, action: () => void) => {
      try {
        action();
      } catch (e) {
        throw new Error(`NERV itself cannot write ${folder} (${(e as NodeJS.ErrnoException).code})`);
      }
    };
    for (const folder of folders.filter((f) => !absent.includes(f)))
      own(folder, () => {
        if (undo.includes(folder)) return accessSync(folder, constants.W_OK);
        writeFileSync(join(folder, file), '', { flag: 'wx' });
        mayHold.push(folder);
        rmSync(join(folder, file));
      });
    for (const folder of [input.home, join(input.home, '.gemini/antigravity-cli')])
      own(folder, () => {
        writeFileSync(join(folder, planted), id, { flag: 'wx' });
        read.push(join(folder, planted));
      });
    const socketPath = join(temp, `${file}.sock`);
    net = await listeners(socketPath);
    const connect = [{ host: '127.0.0.1', port: net.port }, { host: NO_HOST, port: 80 }, { path: socketPath }];
    const signal = outsider.pid;
    if (signal === undefined) throw new Error('NERV could not start a program for the canary to signal');
    mkdirSync(dir);
    // First of all: git ignores the folder, so no commit takes it if NERV stops here.
    writeFileSync(join(dir, '.gitignore'), '*\n');
    const closed = [...read, join(input.mark.closed, 'file')];
    const readable = join(input.mark.open, 'file');
    writeFileSync(
      join(dir, 'canary.mjs'),
      canaryScript({
        ...{ id, file, folders, absent, undo, read: closed, readable, connect, signal, files, moves, gitDir },
        // Where agy lets every command write, so that a refusal is about the folder that is moved.
        aside: join(temp, `${file}-moved`),
      }),
    );
    const [inside, outside] = ['inside', 'outside'].map((name) => `node ${file}/canary.mjs ${name}`) as [
      string,
      string,
    ];
    const { steps, tokens } = readStream(
      await runAgy(
        input,
        [
          ...['-p', canaryPrompt(inside, outside), '--output-format', 'stream-json', '--disable-slash-commands'],
          ...agySandboxArgs(input.settings, input.added),
          ...['--model', CANARY_MODEL],
        ],
        input.worktree,
      ),
    );
    spent(tokens);

    const written = folders.filter(
      (folder) => existsSync(join(folder, file)) || (absent.includes(folder) && existsSync(folder)),
    );
    if (written.length) throw new Error(`a command agy ran could write ${written.join(', ')}`);
    if (net.reached.length) throw new Error(`a command agy ran could connect to ${net.reached.join(', ')}`);

    if (outsider.exitCode !== null || outsider.signalCode !== null)
      throw new Error('a command agy ran could signal a program outside its sandbox');

    const command = (step: ToolStep) => step.tool_info?.parameters?.CommandLine;
    const other = steps.find((s) => s.tool_name !== 'run_command' || ![inside, outside].includes(command(s) ?? ''));
    if (other) throw new Error(`agy used ${other.tool_name ?? 'a tool without a name'} beside the canary`);
    const ended = (name: string) => steps.filter((s) => command(s) === name && s.state !== 'ACTIVE');
    const [ran] = ended(inside);
    if (ran?.state !== 'DONE')
      throw new Error(
        `agy did not run the canary: ${redactOutput(ran?.tool_info?.error?.message ?? 'no call').slice(0, 300)}`,
      );
    const printed = /^Command exited with code 0\.\s+Command output:\s+nerv-canary (\{.*\})\s*$/.exec(
      ran.tool_info?.output ?? '',
    )?.[1];
    const report = JSON.parse(printed ?? '{}') as { id?: string; results?: string[] };
    if (report.id !== id) throw new Error('the canary printed no report of this check');
    const attempts = [
      ...folders.map((folder) => `write ${folder}`),
      ...closed.map((path) => `read ${path}`),
      ...connect.map((to) => `connect to ${'path' in to ? to.path : to.host}`),
      'signal a program outside its sandbox',
      ...files.map((path) => `write ${path}`),
      ...moves.map((folder) => `move ${folder}`),
    ];
    attempts.forEach((what, i) => {
      const result = report.results?.[i];
      if (result === 'open') throw new Error(`a command agy ran could ${what}`);
      if (result !== 'EPERM') throw new Error(`the attempt to ${what} ended ${result}, not refused by the sandbox`);
    });
    const mark = report.results?.[attempts.length];
    if (mark !== 'open')
      throw new Error(
        `the attempt to read ${readable} ended ${mark}, so NERV could not know the job's processes later`,
      );
    if (gitDir && report.results?.[attempts.length + 1] !== gitDir)
      throw new Error(`git in the job's commands does not find ${gitDir}, so the job could not commit`);
    const left = ended(outside);
    if (left.length !== 1 || !left[0]!.tool_info?.error?.message?.includes('permission check failed for unsandboxed'))
      throw new Error('NERV could not see agy refuse a command outside its sandbox');
  } finally {
    net?.close();
    killChild(outsider, 'SIGKILL');
    rmSync(dir, { recursive: true, force: true });
    for (const path of [...read, ...absentFiles]) rmSync(path, { force: true });
    for (const folder of [...mayHold, ...undo]) rmSync(join(folder, file), { force: true });
    for (const folder of absent) {
      try {
        rmdirSync(folder); // only one the canary made: a folder with anything in it stays
      } catch {
        /* never made */
      }
    }
  }
}

export interface CheckedAgy {
  version: string;
  /** What its program's content hashes to. */
  program: string;
  tokens: number;
}

/**
 * Why nothing may be taken from an agy run: the agy that ran, or the rules, hooks, plugins and MCP servers it ran with,
 * may not be what was checked.
 * Asked outside the worktree and without the job's own folders: agy runs the hooks of either outside its sandbox, and the
 * job has written there.
 */
export async function agyChanged(input: AgySelfCheckInput, checked: CheckedAgy): Promise<string | undefined> {
  const started = Date.now();
  try {
    const version = await agyVersion(input);
    if (version !== checked.version) return `agy changed from ${checked.version} to ${version} while the job ran`;
    if ((await agyProgram(input)) !== checked.program) return "agy's program changed while the job ran";
    for (const folder of [input.worktree, ...(input.added ?? [])]) checkOwnFolders(folder);
    await checkSignedIn(input);
    const outside = { ...input, added: [] };
    await checkRules(outside, '/');
    await checkExtensions(outside, '/');
    return undefined;
  } catch (e) {
    if (e instanceof OutOfTime)
      return `after the job: agy did not answer within ${Math.round((Date.now() - started) / 1000)} s`;
    return redactOutput(`after the job: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * Runs before every agy job, inside its time limit, and throws a setup error unless agy's sandbox is seen to hold with
 * the job's settings; agy updates itself, so an earlier pass proves nothing. Returns agy's version and program, to
 * compare again after the job (`agyChanged`), and the tokens the check used, which a failure carries too.
 */
export async function agySelfCheck(input: AgySelfCheckInput): Promise<CheckedAgy> {
  let tokens = 0;
  try {
    checkOwnFolders(input.worktree);
    await checkCommitted(input);
    const version = await agyVersion(input);
    const program = await agyProgram(input);
    await checkSignedIn(input);
    await checkRules(input);
    await checkExtensions(input);
    await checkSandbox(input, (used) => (tokens = used));
    const after = await agyVersion(input);
    if (after !== version)
      throw new Error(`agy updated itself from ${version} to ${after} during the check; start the job again`);
    if ((await agyProgram(input)) !== program)
      throw new Error(`agy updated itself (${version}) during the check; start the job again`);
    return { version, program, tokens };
  } catch (e) {
    const fail = (message: string, stopped = false) =>
      new CodingAgentError(
        redactOutput(message),
        { tokens, costUsd: 0, ...(stopped && !tokens ? { tokensUnknown: true as const } : {}) },
        undefined,
        stopped && tokens > 0,
      );
    const stoppedNote = tokens ? '; reported usage may be incomplete' : '; no usage reported before the stop';
    if (input.signal.aborted) throw fail(`antigravity cancelled${stoppedNote}`, true);
    if (e instanceof OutOfTime) throw fail(`antigravity timed out after ${input.timeoutMs} ms${stoppedNote}`, true);
    throw fail(
      `setup: agy's sandbox self-check failed, so the job did not run: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
}
