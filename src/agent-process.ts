/** B-449-T03: whether a process of a queue runner (claude, codex…) runs on this machine, read from `ps`. */
import { execFileSync } from 'node:child_process';

/**
 * The command word of each runner whose process name is known and specific. Any other runner (antigravity,
 * claude-sdk, opencode-local, a free-text name) is always alive, so its claim never times out: a live claim is
 * never ended. `claude` matches every Claude Code session on the machine, so an unrelated session keeps a dead
 * claude claim alive; that errs the safe way.
 */
const WORD: Record<string, string> = { claude: 'claude', codex: 'codex' };

/** The machine's process table, one command line per line. */
function readPs(): string {
  return execFileSync('ps', ['-axo', 'command='], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    maxBuffer: 16 * 1024 * 1024,
  });
}

/** True when a process names the runner; true as well for a runner not in WORD and when `ps` fails, so a claim is never ended on a guess. */
export function agentAlive(runner: string, ps: () => string = readPs): boolean {
  const word = WORD[runner];
  if (!word) return true;
  let table: string;
  try {
    table = ps();
  } catch {
    return true;
  }
  const own = new RegExp(`(^|[/\\s])${word}(\\s|$)`);
  return table.split('\n').some((line) => own.test(line));
}
