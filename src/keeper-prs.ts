/**
 * F-256-T13, F-192-T05: the open pull requests of a project as the keeper reads them: those that stand still, failed to
 * land or were read and need changes. One that the lander, a reader or a repair has, or that waits for the owner, is no
 * finding (src/at-work.ts). The lander itself is looked at apart. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import { changesAsked, prNumber, takenPrs } from './at-work.ts';
import type { Found, Reading } from './keeper.ts';
import { jobOfBranch } from './lander.ts';
import { landingFindings, LandingRounds, type LandingProject } from './landing-rounds.ts';

const DAY_MS = 24 * 60 * 60_000;

/** `branches`: of the open pull requests. */
export function prReading(
  idle: Reading,
  branches: ReadonlyMap<number, string>,
  db: DatabaseSync,
  project: string,
  now: Date,
): Reading {
  if ('unread' in idle) return idle;
  const said = new LandingRounds(db).view(now).find((p) => p.repo === project);
  const taken = takenPrs(db, project, now);
  // What the lander will take, and what it says waits for the owner.
  for (const w of said?.prs ?? []) if (w.lands || w.why.startsWith("waits for the owner's answer")) taken.add(w.pr);
  const found = new Map<number, Found>();
  const clears = 'It is merged or closed, or its checks pass again.';
  for (const b of said?.back ?? [])
    if (branches.has(b.pr))
      found.set(b.pr, {
        subject: `#${b.pr}`,
        what: `Pull request #${b.pr} does not land: ${b.why}.`,
        clears,
        since: b.since,
      });
  for (const [pr, ended] of changesAsked(db, project)) {
    const branch = branches.get(pr);
    // Whoever works on it in a session of his own has a day for it, as for a red check.
    if (branch === undefined || (!jobOfBranch(branch) && now.getTime() - Date.parse(ended) < DAY_MS)) continue;
    const what = `The review of pull request #${pr} asks for changes; they are in its comments.`;
    found.set(pr, {
      subject: `#${pr}`,
      what,
      clears: 'It is merged or closed, or its newest commit is approved.',
      since: ended,
    });
  }
  const why = (pr: number) => said?.prs.find((w) => w.pr === pr)?.why;
  for (const f of idle.found) {
    const pr = prNumber(f.subject);
    if (pr === null || found.has(pr)) continue;
    found.set(pr, why(pr) ? { ...f, what: `${f.what} It waits: ${why(pr)}.` } : f);
  }
  return { found: [...found].filter(([pr]) => !taken.has(pr)).map(([, f]) => f) };
}

/** How the lander itself goes on in a project. */
export function landerReading(rounds: readonly LandingProject[], project: string, now: Date): Reading {
  const said = rounds.find((p) => p.repo === project);
  return said ? { found: landingFindings(said, now) } : { unread: 'The lander has not looked at this project yet.' };
}
