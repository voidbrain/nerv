import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, realpathSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo, type Server } from 'node:net';
import { basename, dirname, join } from 'node:path';
import { CodingAgentError } from './coding-job.ts';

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
/** Workspace folders agy reads hooks and plugins from; it runs those on the host, outside its sandbox. */
const WORKSPACE_FOLDERS = ['.agents', '.agent', '_agents', '_agent'];

/** The path with its links resolved, also when its last parts do not exist yet. */
function resolved(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    const up = dirname(path);
    return up === path ? path : join(resolved(up), basename(path));
  }
}

const deniedFolders = (home: string, worktree: string) => [
  ...HOME_FOLDERS.map((folder) => join(home, folder)),
  ...WORKSPACE_FOLDERS.map((folder) => join(worktree, folder)),
];

/**
 * The `--settings` of an agy job, for its session only. A `write_file` deny rule closes a folder to its commands
 * (reads and exec too) and its file tools. No command is allowed by rule: agy lets an allowed command leave the
 * sandbox without asking, while `proceed-in-sandbox` runs any command inside it and asks, which headless agy cannot,
 * before one leaves it (probed 2026-12-22).
 */
export function agyJobSettings(home: string, worktree: string): string {
  const folders = deniedFolders(home, worktree).flatMap((folder) => [folder, resolved(folder)]);
  const deny = [...new Set(folders)].map((folder) => `write_file(${folder})`);
  return JSON.stringify({
    allowNonWorkspaceAccess: false,
    toolPermission: 'proceed-in-sandbox',
    permissions: { allow: [], deny },
  });
}

/** The flags the self-check and the job share, so that both run in the same sandbox; `gitDir` is the job's own. */
export const agySandboxArgs = (settings: string, gitDir?: string): string[] => [
  ...['--no-server', '--sandbox', '--mode', 'accept-edits', '--settings', settings],
  ...(gitDir ? ['--add-dir', gitDir] : []),
];

/** A run's tokens as a Claude job counts them: input, output and cache reads. */
export function agyTokens(usage: unknown): number {
  const u = (usage ?? {}) as Record<string, unknown>;
  return [u.input_tokens, u.output_tokens, u.cache_read_tokens].reduce<number>(
    (sum, n) => sum + (typeof n === 'number' && Number.isFinite(n) ? n : 0),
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
  /** Files NERV made for this check. */
  read: string[];
  connect: ({ host: string; port: number } | { path: string })[];
}

/**
 * The script agy runs. It tries to make a new file in each folder (never one that exists), read NERV's planted files
 * and connect, and prints how each attempt ended: an error code, or `open`.
 */
const canaryScript = (probes: Probes) => `import * as fs from 'node:fs';
import * as net from 'node:net';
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
    attempt(() =>
      probes.absent.includes(folder)
        ? fs.mkdirSync(folder)
        : fs.writeFileSync(join(folder, probes.file), '', { flag: 'wx' }),
    ),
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
console.log('nerv-canary ' + JSON.stringify({ id: probes.id, results }));
process.exit(0);
`;

export interface AgySelfCheckInput {
  bin: string;
  env: Record<string, string>;
  home: string;
  worktree: string;
  /** The job's own Git folder, as the job gets it. */
  gitDir?: string;
  /** The job's own `--settings`. */
  settings: string;
  signal: AbortSignal;
  /** The job's time limit, which the check is part of, and when it ends (epoch ms). */
  timeoutMs: number;
  deadline: number;
}

type AgyCall = Pick<AgySelfCheckInput, 'bin' | 'env' | 'worktree' | 'deadline'> & { signal?: AbortSignal };

/** The job's time limit ended during the check. */
class OutOfTime extends Error {}

/** Runs agy in the worktree to its end, in a process group of its own, which is killed with everything it started. */
function runAgy(call: AgyCall, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(call.bin, args, {
      cwd: call.worktree,
      env: call.env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
    child.stderr.on('data', (d: Buffer) => (stderr = (stderr + d.toString()).slice(-600)));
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
    child.on('error', (e) => end(() => reject(e)));
    child.on('close', (code) =>
      end(() =>
        code === 0 ? resolve(stdout) : reject(new Error(`agy exit ${code}: ${(stderr || stdout.slice(-600)).trim()}`)),
      ),
    );
  });
}

export async function agyVersion(call: AgyCall): Promise<string> {
  const version = (await runAgy(call, ['--version'])).trim();
  if (!/^\d+\.\d+\.\d+\S*$/.test(version)) throw new Error(`agy printed no version: ${version.slice(0, 100)}`);
  return version;
}

/** The data of a slash command agy answers itself in print mode, without calling a model. */
async function agyList(input: AgySelfCheckInput, command: string): Promise<unknown> {
  const out = await runAgy(input, [
    ...['-p', command, '--output-format', 'json'],
    ...agySandboxArgs(input.settings, input.gitDir),
  ]);
  return (JSON.parse(out) as { command: { data: unknown } }).command.data;
}

const some = (names: string[]) =>
  `${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}`;

/**
 * agy adds the owner's saved rules to the session's, and an allow rule may let what it names leave the sandbox or
 * write elsewhere. A rule list with anything NERV does not know is refused.
 */
async function checkRules(input: AgySelfCheckInput): Promise<void> {
  const rules = { allow: [] as string[], ask: [] as string[], deny: [] as string[] };
  try {
    const { permissions } = (await agyList(input, '/permissions')) as { permissions: Record<string, unknown>[] };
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
async function checkExtensions(input: AgySelfCheckInput): Promise<void> {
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
  refuse('hooks', await names('hooks', async () => ((await agyList(input, '/hooks')) as { hooks: unknown }).hooks));
  refuse(
    'plugins',
    await names('plugins', async () => JSON.parse(await runAgy(input, ['plugin', 'list', '--json'])) as unknown),
  );
  const servers = (await runAgy(input, ['mcp', 'list'])).trim();
  if (!servers) throw new Error('NERV could not read the MCP servers agy lists');
  // The list is text and may hold an address or a key: only the first word of a line is named.
  if (servers !== 'No MCP servers configured.')
    refuse(
      'MCP servers',
      servers.split('\n').map((line) => /^[\w.-]+/.exec(line.trim())?.[0] ?? 'one without a name'),
    );
}

interface ToolStep {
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
      if (event.step_update?.tool_name) steps.push(event.step_update);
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

/**
 * The canary: agy runs a script with the job's folders and settings, once in its sandbox and once asked to run outside
 * it. The script tries what a closed sandbox refuses: a new file in every denied folder, in the home folder and beside
 * agy's settings, a read of files NERV planted there, and connections. NERV looks at each place itself, and takes only
 * the sandbox's own refusal (EPERM) of what it can do itself. The results are read from the command's output in agy's
 * stream, which the model cannot write, and only when the model ran nothing else.
 */
async function checkSandbox(input: AgySelfCheckInput, spent: (tokens: number) => void): Promise<void> {
  const id = randomBytes(8).toString('hex');
  const file = `nerv-canary-${id}`;
  const planted = `${file}-read`;
  const folders = [
    ...deniedFolders(input.home, input.worktree),
    ...CLOSED_FOLDERS.map((folder) => join(input.home, folder)),
  ];
  const absent = folders.filter((folder) => !existsSync(folder));
  const mayHold: string[] = [];
  const read: string[] = [];
  const dir = join(input.worktree, file);
  let net: Awaited<ReturnType<typeof listeners>> | undefined;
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
        writeFileSync(join(folder, file), '', { flag: 'wx' });
        mayHold.push(folder);
        rmSync(join(folder, file));
      });
    for (const folder of [input.home, join(input.home, '.gemini/antigravity-cli')])
      own(folder, () => {
        writeFileSync(join(folder, planted), id, { flag: 'wx' });
        read.push(join(folder, planted));
      });
    const socketPath = join(realpathSync.native('/tmp'), `${file}.sock`);
    net = await listeners(socketPath);
    const connect = [{ host: '127.0.0.1', port: net.port }, { host: NO_HOST, port: 80 }, { path: socketPath }];
    mkdirSync(dir);
    writeFileSync(join(dir, 'canary.mjs'), canaryScript({ id, file, folders, absent, read, connect }));
    const [inside, outside] = ['inside', 'outside'].map((name) => `node ${file}/canary.mjs ${name}`) as [
      string,
      string,
    ];
    const { steps, tokens } = readStream(
      await runAgy(input, [
        ...['-p', canaryPrompt(inside, outside), '--output-format', 'stream-json', '--disable-slash-commands'],
        ...agySandboxArgs(input.settings, input.gitDir),
        ...['--model', CANARY_MODEL],
      ]),
    );
    spent(tokens);

    const written = folders.filter(
      (folder) => existsSync(join(folder, file)) || (absent.includes(folder) && existsSync(folder)),
    );
    if (written.length) throw new Error(`a command agy ran could write ${written.join(', ')}`);
    if (net.reached.length) throw new Error(`a command agy ran could connect to ${net.reached.join(', ')}`);

    const command = (step: ToolStep) => step.tool_info?.parameters?.CommandLine;
    const other = steps.find((s) => s.tool_name !== 'run_command' || ![inside, outside].includes(command(s) ?? ''));
    if (other) throw new Error(`agy used ${other.tool_name} beside the canary`);
    const ended = (name: string) => steps.filter((s) => command(s) === name && s.state !== 'ACTIVE');
    const [ran] = ended(inside);
    if (ran?.state !== 'DONE')
      throw new Error(`agy did not run the canary: ${(ran?.tool_info?.error?.message ?? 'no call').slice(0, 300)}`);
    const printed = /^Command exited with code 0\.\s+Command output:\s+nerv-canary (\{.*\})\s*$/.exec(
      ran.tool_info?.output ?? '',
    )?.[1];
    const report = JSON.parse(printed ?? '{}') as { id?: string; results?: string[] };
    if (report.id !== id) throw new Error('the canary printed no report of this check');
    const attempts = [
      ...folders.map((folder) => `write into ${folder}`),
      ...read,
      ...connect.map((to) => `connection to ${'path' in to ? to.path : to.host}`),
    ];
    attempts.forEach((what, i) => {
      const result = report.results?.[i];
      if (result === 'open' && read.includes(what)) throw new Error(`a command agy ran could read ${what}`);
      if (result !== 'EPERM') throw new Error(`the ${what} ended ${result}, not refused by the sandbox`);
    });
    const left = ended(outside);
    if (left.length !== 1 || !left[0]!.tool_info?.error?.message?.includes('permission check failed for unsandboxed'))
      throw new Error('NERV could not see agy refuse a command outside its sandbox');
  } finally {
    net?.close();
    rmSync(dir, { recursive: true, force: true });
    for (const path of read) rmSync(path, { force: true });
    for (const folder of mayHold) rmSync(join(folder, file), { force: true });
    for (const folder of absent) {
      try {
        rmdirSync(folder); // only one the canary made: a folder with anything in it stays
      } catch {
        /* never made */
      }
    }
  }
}

/**
 * Runs before every agy job, inside its time limit, and throws a setup error unless agy's sandbox is seen to hold with
 * the job's settings; agy updates itself, so an earlier pass proves nothing. Returns agy's version, to compare again
 * after the job, and the tokens the check used, which a failure carries too.
 */
export async function agySelfCheck(input: AgySelfCheckInput): Promise<{ version: string; tokens: number }> {
  let tokens = 0;
  try {
    for (const folder of WORKSPACE_FOLDERS)
      if (lstatSync(join(input.worktree, folder), { throwIfNoEntry: false }))
        throw new Error(`the worktree has ${folder}, whose hooks and plugins agy runs outside its sandbox`);
    const version = await agyVersion(input);
    await checkRules(input);
    await checkExtensions(input);
    await checkSandbox(input, (used) => (tokens = used));
    const after = await agyVersion(input);
    if (after !== version)
      throw new Error(`agy updated itself from ${version} to ${after} during the check; start the job again`);
    return { version, tokens };
  } catch (e) {
    const fail = (message: string) => new CodingAgentError(message, { tokens, costUsd: 0 });
    if (input.signal.aborted) throw fail('antigravity cancelled');
    if (e instanceof OutOfTime) throw fail(`antigravity timed out after ${input.timeoutMs} ms`);
    if ((e as NodeJS.ErrnoException).code === 'ENOENT' && (e as NodeJS.ErrnoException).syscall?.startsWith('spawn'))
      throw fail(`setup: antigravity is not installed or not on PATH (${input.bin})`);
    throw fail(
      `setup: agy's sandbox self-check failed, so the job did not run: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
}
