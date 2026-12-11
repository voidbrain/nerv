/**
 * F-185-T11: a repository's open PR count from the GitHub CLI, the agent's own PRs and the others', so a queue takes no
 * new step while merging lags behind. Plain TypeScript.
 */
import { execFileSync } from 'node:child_process';
import { gitCommandEnv } from './coding-job.ts';
import type { OpenPrCount } from './queues.ts';

export const ghList = (args: string[], timeout = 20_000): string =>
  execFileSync('gh', args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    env: gitCommandEnv(),
    timeout,
  });

/** The open PRs of voidbrain/`repo`, or why they cannot be counted. */
export function countOpenPrs(repo: string, run: (args: string[]) => string = ghList): OpenPrCount {
  let out: string;
  try {
    out = run(['pr', 'list', '--repo', `voidbrain/${repo}`, '--state', 'open', '--json', 'number', '--limit', '1000']);
  } catch (e) {
    if ((e as { code?: string }).code === 'ENOENT') return { open: null, why: 'the GitHub CLI (gh) is not installed' };
    const first = String((e as { stderr?: string }).stderr || (e as Error).message).split('\n')[0]!;
    return { open: null, why: `gh failed: ${first.slice(0, 200)}` };
  }
  try {
    const list: unknown = JSON.parse(out);
    if (Array.isArray(list)) return { open: list.length };
  } catch {
    // An answer that is not JSON falls through to the plain reason.
  }
  return { open: null, why: 'gh answered something that is not a list of PRs' };
}
