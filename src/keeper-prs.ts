/**
 * F-256-T13, F-192-T05: the open pull requests of a project as the keeper reads them: those that stand still, failed to
 * land, were read and need changes, or have nobody who takes them next (src/pr-roles.ts). One that the lander, a
 * reader or a repair has, or that waits for the owner, is no
 * finding (src/at-work.ts). The lander itself is looked at apart. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import { changesAsked, prNumber, takenPrs } from './at-work.ts';
import type { StillDraft } from './job-rules.ts';
import type { Found, Reading } from './keeper.ts';
import { jobOfBranch } from './lander.ts';
import { landingFindings, LandingRounds, type LandingProject } from './landing-rounds.ts';
import { countOf } from './open-prs.ts';
import { nextRole } from './pr-roles.ts';
import type { OpenPrCount } from './queues.ts';

const OWNER = 'voidbrain';
const DAY_MS = 24 * 60 * 60_000;

/** An open pull request: its branch, and whether it is ours to repair. */
export interface OpenPr {
  ref: string;
  ours: boolean;
  /** When it last moved. */
  moved?: string;
}

/** What the look asks GitHub of each open pull request. */
export const PR_FIELDS =
  '[.[] | {number, updated_at, ref: .head.ref, head: .head.repo.full_name, login: .user.login, ' +
  'bot: (.user.type != "User"), draft, asks: ((.body // "") | test("(^|\\n)Waits for the owner: *[^\\\\s]"))}]';

/**
 * The open pull requests by number. Ours: opened by our own account from a branch of the project itself, and not
 * waiting for the owner by its own words. What GitHub does not say makes it not ours.
 */
export function openPrs(list: unknown, project: string): Map<number, OpenPr> {
  const rows = (Array.isArray(list) ? list : []) as Record<string, unknown>[];
  return new Map(
    rows.map((p) => [
      Number(p['number']),
      {
        ref: String(p['ref'] ?? ''),
        ours:
          p['login'] === OWNER &&
          p['bot'] === false &&
          typeof p['draft'] === 'boolean' &&
          p['asks'] === false &&
          p['head'] === `${OWNER}/${project}`,
        moved: String(p['updated_at'] ?? ''),
      },
    ]),
  );
}

/** F-256-T73: the same list as the queues count it, for their limits; `still`: the drafts that cannot move. */
export function prCount(list: unknown, still: ReadonlyMap<number, StillDraft['who']>): OpenPrCount {
  const rows = Array.isArray(list) ? (list as { number: number; draft?: unknown }[]) : null;
  if (!rows?.every((p) => typeof p?.draft === 'boolean'))
    return { open: null, why: 'GitHub did not say which pull requests are drafts.' };
  return countOf(
    rows.map((p) => ({ number: p.number, isDraft: p.draft })),
    still,
  );
}

export function prReading(
  idle: Reading,
  open: ReadonlyMap<number, OpenPr>,
  db: DatabaseSync,
  project: string,
  now: Date,
): Reading {
  if ('unread' in idle) return idle;
  const said = new LandingRounds(db).view(now).find((p) => p.repo === project);
  const taken = takenPrs(db, project, now);
  // What the lander will take, and what it says waits for the owner.
  for (const w of said?.prs ?? []) if (w.lands || nextRole(w.why) === 'owner') taken.add(w.pr);
  const found = new Map<number, Found>();
  const clears = 'It is merged or closed, or its checks pass again.';
  for (const b of said?.back ?? [])
    if (open.has(b.pr))
      found.set(b.pr, {
        subject: `#${b.pr}`,
        what: `Pull request #${b.pr} does not land: ${b.why}.`,
        clears,
        since: b.since,
      });
  for (const [pr, ended] of changesAsked(db, project)) {
    const branch = open.get(pr)?.ref;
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
  // Each other one of ours has a role that takes it next: the keeper repairs what is wrong with it, the others have a day.
  for (const { pr, why: reason, since } of said?.prs ?? []) {
    const own = open.get(pr);
    if (!own || found.has(pr)) continue;
    const role = nextRole(reason);
    const still = Date.parse(own.moved ?? '') > Date.parse(since) ? own.moved! : since;
    const atOnce = role === null || (role === 'project-keeper' && jobOfBranch(own.ref) !== null);
    if (!atOnce && now.getTime() - Date.parse(still) < DAY_MS) continue;
    const what =
      role === null
        ? `No role takes pull request #${pr} next: ${reason}.`
        : role === 'project-keeper'
          ? `Pull request #${pr} does not land: ${reason}.`
          : `Pull request #${pr} has had nobody for a day: ${reason}.`;
    found.set(pr, { subject: `#${pr}`, what, clears, since: still });
  }
  // Open, but somebody has it or it is not ours: in hand, which is not gone.
  const held = [...open].flatMap(([pr, { ours }]) => (taken.has(pr) || !ours ? [pr] : []));
  return {
    found: [...found].filter(([pr]) => !held.includes(pr)).map(([, f]) => f),
    ...(held.length ? { held: held.map((pr) => `#${pr}`) } : {}),
  };
}

/** How the lander itself goes on in a project. */
export function landerReading(rounds: readonly LandingProject[], project: string, now: Date): Reading {
  const said = rounds.find((p) => p.repo === project);
  return said ? { found: landingFindings(said, now) } : { unread: 'The lander has not looked at this project yet.' };
}
