/**
 * F-192-T06: a lander that an earlier NERV started and that still runs. Past its limit it is stopped, so the lock of
 * tools/merge-when-green.mjs, which counts only while its process lives, is free for the next one. Only the very process
 * NERV started is stopped: its number, start time and command must all be the same. Plain TypeScript.
 */
import { execFileSync } from 'node:child_process';
import { basename } from 'node:path';
import type { LandingRounds } from './landing-rounds.ts';

/** The start time and command line of a process; null when it ended or this system does not say. */
export function processSays(pid: number): { born: string; command: string } | null {
  try {
    const said = execFileSync('ps', ['-o', 'lstart=,command=', '-p', String(pid)], {
      encoding: 'utf8',
      env: { ...process.env, LC_ALL: 'C' },
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    // "Wed Dec 30 01:52:07 2026 node …"
    const m = /^(\S+ +\S+ +\d+ +[\d:]+ +\d+) +(.+)$/s.exec(said);
    return m && { born: m[1]!, command: m[2]! };
  } catch {
    return null;
  }
}

/** Whether such a lander still holds the repository; one that is gone gets its end written. */
export function leftoverRuns(rounds: LandingRounds, repo: string, tool: string): boolean {
  const run = rounds.openRuns().find((r) => r.repo === repo);
  if (!run) return false;
  const same = () => {
    const now = run.pid && run.born ? processSays(run.pid) : null;
    return now?.born === run.born && now.command.includes(basename(tool));
  };
  if (!same()) {
    rounds.runEnded(repo);
    return false;
  }
  if (Date.now() >= Date.parse(run.due)) {
    process.kill(run.pid!, 'SIGTERM');
    setTimeout(() => same() && process.kill(run.pid!, 'SIGKILL'), 60_000).unref();
  }
  return true;
}
