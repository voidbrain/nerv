/**
 * F-260-T04: one reading of GitHub from what NERV already knows: the status page (src/service-status.ts) and the check
 * counts (src/github-busy.ts). It says works, slow, down or not read; what waits and runs; and whose turn it is: GitHub's,
 * ours (our own pull requests fill the line) or nobody's. A source not read says "not read" with the time of its last
 * reading, never an old state as today's. Plain TypeScript.
 */
import { WAITING_CHECKS_LIMIT } from './github-busy.ts';
import type { ServiceStatus } from './service-status.ts';

export interface GithubState {
  state: 'works' | 'slow' | 'down' | 'not read';
  turn: 'github' | 'ours' | 'nobody';
  incident: string | null;
  /** Check jobs that wait and run; null when the counts are not read. */
  waiting: number | null;
  running: number | null;
  /** How long the oldest waiting check has waited. */
  oldestWaitMs: number | null;
  /** When the counts were last read (epoch ms), or null when never. */
  checksReadAt: number | null;
  projects: string[];
  line: string;
}

export interface GithubStateInput {
  service: ServiceStatus;
  checks: { waiting: number; running: number; oldest: number | null; readAt: number } | null;
  /** The waiting checks of our own pull requests and the projects that have them. */
  ours: { waiting: number; projects: string[] };
  now: number;
  /** When the counts were last read, for a reading that failed now. */
  checksLastRead?: number | null;
}

const minutes = (ms: number) => `${Math.round(ms / 60_000)} min`;

export function githubState({ service, checks, ours, now, checksLastRead = null }: GithubStateInput): GithubState {
  const waiting = checks?.waiting ?? null;
  const base = {
    incident: service.incident,
    waiting,
    running: checks?.running ?? null,
    oldestWaitMs: checks?.oldest != null ? Math.max(0, now - checks.oldest) : null,
    checksReadAt: checks?.readAt ?? checksLastRead,
    projects: ours.projects,
  };
  if (service.state === 'unknown' || !checks) {
    const last = base.checksReadAt === null ? 'never read' : `last read ${new Date(base.checksReadAt).toISOString()}`;
    const what = service.state === 'unknown' ? `status page, read ${service.checked}` : `check counts, ${last}`;
    return { ...base, state: 'not read', turn: 'nobody', line: `GitHub: not read (${what})` };
  }
  const ourShare = checks.waiting > 0 && ours.waiting * 2 > checks.waiting;
  const state: GithubState['state'] =
    service.state === 'major'
      ? 'down'
      : service.state === 'minor' || checks.waiting > WAITING_CHECKS_LIMIT
        ? 'slow'
        : 'works';
  const turn: GithubState['turn'] =
    state === 'down' ? 'github' : state === 'works' ? 'nobody' : ourShare && service.state === 'ok' ? 'ours' : 'github';
  const parts = [
    `GitHub ${state}`,
    service.incident ?? (service.state === 'ok' ? null : service.description),
    `${checks.waiting} wait, ${checks.running} run`,
    base.oldestWaitMs !== null && checks.waiting > 0 ? `oldest ${minutes(base.oldestWaitMs)}` : null,
    turn === 'github' ? "GitHub's turn" : turn === 'ours' ? `our turn (${ours.projects.join(', ')})` : null,
  ];
  return { ...base, state, turn, line: parts.filter(Boolean).join(': ') };
}
