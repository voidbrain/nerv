/** B-449-T03: whether a process of a queue runner (claude, codex…) runs on this machine, read from `ps`. */
import { execFileSync } from 'node:child_process';

/** The command word a runner's process carries (claude-sdk runs under claude's own CLI name). */
const WORD: Record<string, string> = { 'claude-sdk': 'claude', 'opencode-local': 'opencode' };

/** The machine's process table, one command line per line. */
function readPs(): string {
  return execFileSync('ps', ['-axo', 'command='], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    maxBuffer: 16 * 1024 * 1024,
  });
}

/** True when a process names the runner; true as well when `ps` fails, so a claim is never ended on a guess. */
export function agentAlive(runner: string, ps: () => string = readPs): boolean {
  let table: string;
  try {
    table = ps();
  } catch {
    return true;
  }
  const word = WORD[runner] ?? runner;
  const own = new RegExp(`(^|[/\\s])${word.replace(/[^\\w-]/g, '')}(\\s|$)`);
  return table.split('\n').some((line) => own.test(line));
}
