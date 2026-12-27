/**
 * B-439-T10: Codex's limits. NERV runs the harness's collector (`tools/work-usage.mjs collect-codex`), which asks
 * codex's own app server and no model, and writes the reading to the work-usage store, where the rings and the queues
 * read it. It runs in the process that runs the coding jobs: at its start, every 30 minutes and once after each Codex
 * job, one at a time.
 *
 * The collector ends its app server itself, within 10 seconds, also when NERV is gone. NERV gives it a process group of
 * its own and ends the whole of it when the collector is over, as codex may be a wrapper whose child does the work.
 */
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { endGroup, findAgy as findProgram } from './agy-program.ts';
import { scrubAgentEnv } from './coding-agents.ts';
import { whenCodexJobEnds } from './coding-usage.ts';
import { gitCommandEnv, toolDirs } from './tool-path.ts';
import { workUsageStore } from './usage-allowance.ts';

const CODEX_USAGE_EVERY_MS = 30 * 60_000;
/** Longer than the collector's own limit: only for one that does not keep it. */
const COLLECTOR_MS = 30_000;
const COLLECTOR = fileURLToPath(new URL('../tools/work-usage.mjs', import.meta.url));

export type CodexUsageState = 'ok' | 'missing' | 'signed-out' | 'failed';
export interface CodexUsageRead {
  env?: NodeJS.ProcessEnv;
  toolDirs?: readonly string[];
  store?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/** Reads Codex's limits once, with none of NERV's secrets; no app server starts without a login. */
export async function readCodexUsage(read: CodexUsageRead = {}): Promise<CodexUsageState> {
  const base = read.env ?? process.env;
  const env = scrubAgentEnv(gitCommandEnv(base, read.toolDirs ?? toolDirs(base.HOME)));
  const codex = findProgram(env.PATH ?? '', 'codex');
  if (!codex) return 'missing';
  /** Whether it ended well in time. What it prints is not read: it may name the account. */
  const run = (file: string, args: readonly string[]) =>
    new Promise<boolean>((resolve) => {
      if (read.signal?.aborted) return resolve(false);
      const child = spawn(file, args, { cwd: tmpdir(), env, detached: true, stdio: 'ignore' });
      const end = () => child.pid && endGroup(child.pid);
      const timer = setTimeout(end, read.timeoutMs ?? COLLECTOR_MS);
      const over = (ok: boolean) => {
        clearTimeout(timer);
        read.signal?.removeEventListener('abort', end);
        resolve(ok);
      };
      read.signal?.addEventListener('abort', end, { once: true });
      child.on('error', () => over(false));
      child.on('exit', (code) => {
        end();
        over(code === 0);
      });
    });
  if (!(await run(codex, ['login', 'status']))) return 'signed-out';
  const args = [COLLECTOR, 'collect-codex', `--store=${read.store ?? workUsageStore()}`];
  return (await run(process.execPath, args)) ? 'ok' : 'failed';
}

/** Reads now, then every 30 minutes and after each Codex job. Returns its stop, which ends a reading that runs. */
export function startCodexUsage({
  read = (signal) => readCodexUsage({ signal }),
  everyMs = CODEX_USAGE_EVERY_MS,
}: { read?: (signal: AbortSignal) => Promise<CodexUsageState>; everyMs?: number } = {}): () => void {
  const stopped = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  let running = false;
  let again = false;
  let failed = false;
  const pass = async () => {
    clearTimeout(timer);
    running = true;
    do {
      again = false;
      const state = await read(stopped.signal).catch(() => 'failed' as const);
      if (stopped.signal.aborted) return;
      if (state === 'failed' && !failed) console.error('Codex usage not read: the last reading stays, with its time.');
      failed = state === 'failed';
    } while (again);
    running = false;
    timer = setTimeout(() => void pass(), everyMs).unref();
  };
  whenCodexJobEnds(() => {
    if (running) again = true;
    else void pass();
  });
  void pass();
  return () => {
    whenCodexJobEnds(undefined);
    stopped.abort();
    clearTimeout(timer);
  };
}
