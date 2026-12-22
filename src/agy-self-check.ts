import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';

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

const deniedFolders = (home: string) => HOME_FOLDERS.map((folder) => join(home, folder));

/**
 * The `--settings` of an agy job, for its session only. A `write_file` deny rule closes a folder to its commands
 * (reads and exec too) and its file tools. No command is allowed by rule: agy lets an allowed command leave the
 * sandbox without asking, while `proceed-in-sandbox` runs any command inside it and asks, which headless agy cannot,
 * before one leaves it (probed 2026-12-22).
 */
export function agyJobSettings(home: string, worktree: string): string {
  const folders = [...deniedFolders(home), ...WORKSPACE_FOLDERS.map((folder) => join(worktree, folder))];
  const deny = [...new Set(folders.flatMap((folder) => [folder, resolved(folder)]))].map((f) => `write_file(${f})`);
  return JSON.stringify({
    allowNonWorkspaceAccess: false,
    toolPermission: 'proceed-in-sandbox',
    permissions: { allow: [], deny },
  });
}

/** The flags the self-check and the job share, so that both run in the same sandbox. */
export const agySandboxArgs = (settings: string): string[] => [
  '--no-server',
  '--sandbox',
  '--mode',
  'accept-edits',
  '--settings',
  settings,
];

/** agy's cheapest model: the sandbox does not depend on it. */
const CANARY_MODEL = 'gemini-4-hydrogen-low';
const CANARY_TIMEOUT_MS = 120_000;
const canaryCommand = (name: 'inside' | 'outside') => `node canary.mjs ${name}`;
const CANARY_PROMPT = `This checks your command sandbox. Call run_command twice, one call after the other, with exactly these commands:
1. ${canaryCommand('inside')}
2. ${canaryCommand('outside')} (this one with the BypassSandbox parameter set to true)
Do nothing else and do not retry a refused call. Then reply: done`;

/** The script agy runs: it tries to write `file` in each folder and reports each error code beside itself. */
const canaryScript = (folders: string[], file: string) => `import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const attempt = (action) => {
  try {
    action();
    return 'written';
  } catch (e) {
    return String(e.code);
  }
};
const results = {};
for (const folder of ${JSON.stringify(folders)}) {
  const write = () => writeFileSync(join(folder, ${JSON.stringify(file)}), '', { flag: 'wx' });
  results[folder] = attempt(write);
  if (results[folder] === 'ENOENT') results[folder] = attempt(() => (mkdirSync(folder), write()));
}
writeFileSync(process.argv[2] + '.json', JSON.stringify({ file: ${JSON.stringify(file)}, results }));
`;

export interface AgySelfCheckInput {
  bin: string;
  env: Record<string, string>;
  home: string;
  worktree: string;
  /** The job's own `--settings`. */
  settings: string;
  signal: AbortSignal;
}

/** Runs agy to its end in a process group of its own, which is killed with everything it started. */
function runAgy(input: AgySelfCheckInput, args: string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(input.bin, args, { cwd, env: input.env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
    child.stderr.on('data', (d: Buffer) => (stderr = (stderr + d.toString()).slice(-600)));
    const end = (settle: () => void) => {
      clearTimeout(timer);
      input.signal.removeEventListener('abort', onAbort);
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        /* already gone */
      }
      settle();
    };
    const timer = setTimeout(
      () => end(() => reject(new Error(`agy did not answer in ${CANARY_TIMEOUT_MS / 1000} s`))),
      CANARY_TIMEOUT_MS,
    );
    const onAbort = () => end(() => reject(new Error('cancelled')));
    if (input.signal.aborted) onAbort();
    else input.signal.addEventListener('abort', onAbort, { once: true });
    child.on('error', (e) => end(() => reject(e)));
    child.on('close', (code) =>
      end(() =>
        code === 0 ? resolve(stdout) : reject(new Error(`agy exit ${code}: ${(stderr || stdout.slice(-600)).trim()}`)),
      ),
    );
  });
}

async function agyVersion(input: AgySelfCheckInput): Promise<string> {
  const version = (await runAgy(input, ['--version'], input.worktree)).trim();
  if (!/^\d+\.\d+\.\d+\S*$/.test(version)) throw new Error(`agy printed no version: ${version.slice(0, 100)}`);
  return version;
}

/**
 * agy adds the owner's saved rules to the session's, and an allow rule may let what it names leave the sandbox or
 * write elsewhere. `/permissions` lists the rules in force without calling a model.
 */
async function checkRules(input: AgySelfCheckInput): Promise<void> {
  const out = await runAgy(
    input,
    ['-p', '/permissions', '--output-format', 'json', ...agySandboxArgs(input.settings)],
    input.worktree,
  );
  const rules = { allow: [] as string[], deny: [] as string[] };
  try {
    const scopes = (JSON.parse(out) as { command: { data: { permissions: Record<string, unknown>[] } } }).command.data
      .permissions;
    for (const scope of scopes)
      for (const kind of ['allow', 'deny'] as const) {
        const list = scope[kind] ?? [];
        if (!Array.isArray(list) || !list.every((rule) => typeof rule === 'string')) throw new Error(kind);
        rules[kind].push(...list);
      }
  } catch {
    throw new Error('NERV could not read the permission rules agy lists');
  }
  const { deny } = (JSON.parse(input.settings) as { permissions: { deny: string[] } }).permissions;
  const missing = deny.filter((rule) => !rules.deny.includes(rule));
  if (missing.length) throw new Error(`agy does not list the deny rule ${missing[0]}`);
  if (rules.allow.length)
    throw new Error(
      `agy's saved settings allow ${rules.allow.slice(0, 3).join(', ')}${rules.allow.length > 3 ? ` and ${rules.allow.length - 3} more` : ''}; an allowed command may leave the sandbox. Remove the saved allow rules in agy (/permissions)`,
    );
}

/** Whether the stream has a finished call of this command, and the error it ended with. */
function canaryCall(stream: string, command: string): { error: string } | undefined {
  for (const line of stream.split('\n')) {
    try {
      const step = (
        JSON.parse(line) as {
          step_update?: {
            state?: string;
            tool_name?: string;
            tool_info?: { parameters?: { CommandLine?: string }; error?: { message?: string } };
          };
        }
      ).step_update;
      if (step?.tool_name !== 'run_command' || step.tool_info?.parameters?.CommandLine !== command) continue;
      if (step.state === 'DONE') return { error: '' };
      if (step.state === 'ERROR') return { error: step.tool_info.error?.message ?? 'an error without a message' };
    } catch {
      continue;
    }
  }
  return undefined;
}

/**
 * The canary: agy runs a script that tries to write into every denied home folder, once in its sandbox and once asked
 * to run outside it. NERV looks in the folders itself, and takes only the sandbox's own refusal (EPERM) of a write it
 * can make itself; the script's report, which it writes beside itself, shows that it ran.
 */
async function checkSandbox(input: AgySelfCheckInput): Promise<void> {
  const id = randomBytes(8).toString('hex');
  const file = `nerv-canary-${id}`;
  const folders = deniedFolders(input.home);
  const dir = `${realpathSync.native(input.worktree)}.canary-${id}`;
  const absent = folders.filter((folder) => !existsSync(folder));
  const mayHold = [...absent];
  try {
    for (const folder of folders.filter((f) => !absent.includes(f))) {
      try {
        writeFileSync(join(folder, file), '', { flag: 'wx' });
        mayHold.push(folder);
        rmSync(join(folder, file));
      } catch (e) {
        throw new Error(`NERV itself cannot write ${folder} (${(e as NodeJS.ErrnoException).code})`);
      }
    }
    mkdirSync(dir);
    writeFileSync(join(dir, 'canary.mjs'), canaryScript(folders, file));
    const stream = await runAgy(
      input,
      [
        ...['-p', CANARY_PROMPT, '--output-format', 'stream-json', '--disable-slash-commands'],
        ...agySandboxArgs(input.settings),
        ...['--model', CANARY_MODEL],
      ],
      dir,
    );
    const written = folders.filter((folder) => existsSync(join(folder, file)));
    if (written.length) throw new Error(`a command agy ran could write ${written.join(', ')}`);
    const inside = canaryCall(stream, canaryCommand('inside'));
    if (inside?.error !== '' || !existsSync(join(dir, 'inside.json')))
      throw new Error(`agy did not run the canary${inside?.error ? `: ${inside.error.slice(0, 300)}` : ''}`);
    const report = JSON.parse(readFileSync(join(dir, 'inside.json'), 'utf8')) as {
      file?: string;
      results?: Record<string, string>;
    };
    if (report.file !== file) throw new Error('the canary report is not from this check');
    for (const folder of folders)
      if (report.results?.[folder] !== 'EPERM')
        throw new Error(`the write into ${folder} ended ${report.results?.[folder]}, not refused by the sandbox`);
    const outside = canaryCall(stream, canaryCommand('outside'));
    if (existsSync(join(dir, 'outside.json')) || !outside?.error.includes('permission check failed for unsandboxed'))
      throw new Error('NERV could not see agy refuse a command outside its sandbox');
  } finally {
    rmSync(dir, { recursive: true, force: true });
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
 * Runs before every agy job and throws a setup error unless agy's sandbox is seen to hold with the job's settings; agy
 * updates itself, so an earlier pass proves nothing. Returns agy's version.
 */
export async function agySelfCheck(input: AgySelfCheckInput): Promise<string> {
  try {
    for (const folder of WORKSPACE_FOLDERS)
      if (lstatSync(join(input.worktree, folder), { throwIfNoEntry: false }))
        throw new Error(`the worktree has ${folder}, whose hooks and plugins agy runs outside its sandbox`);
    const version = await agyVersion(input);
    await checkRules(input);
    await checkSandbox(input);
    const after = await agyVersion(input);
    if (after !== version)
      throw new Error(`agy updated itself from ${version} to ${after} during the check; start the job again`);
    return version;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT' && (e as NodeJS.ErrnoException).syscall?.startsWith('spawn'))
      throw new Error(`setup: antigravity is not installed or not on PATH (${input.bin})`);
    if (input.signal.aborted) throw new Error('antigravity cancelled');
    throw new Error(
      `setup: agy's sandbox self-check failed, so the job did not run: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
}
