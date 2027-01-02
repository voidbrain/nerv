/**
 * F-256-T15: a role that is late, stuck or not proven is told to the owner by the stall watch (src/stall-watch.ts), with
 * its since. That watch has its own timer, and is neither the scheduler nor the keepers: they cannot tell that they
 * stopped. NERV itself down is seen from outside it (src/silent-look.ts). Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { RepairLimits } from './config-switches.ts';
import type { DateLanguage } from './dates.ts';
import { inClone, INDEX_CLONES } from './keeper-clones.ts';
import { ROLES } from './keeper-duties.ts';
import type { LiveIndexGraphView } from './live-index.ts';
import { inLanguage } from './notice-italian.ts';
import { readPurposeFacts, rolePurposes } from './role-purpose.ts';
import { readCommits, readRoleTimes, type RoleTimes, type RunResult } from './role-times.ts';
import { silentRunOf } from './silent-look.ts';
import type { Stall } from './stall-notices.ts';

const WORDS = {
  late: { en: 'did not start in its time', it: 'non è partito in tempo' },
  stuck: { en: 'started and does not end', it: 'è partito e non finisce' },
  failed: { en: 'its last run failed', it: 'l’ultimo giro non è riuscito' },
  unproven: { en: 'says it ran, and nothing shows what it did', it: 'dice di aver lavorato, e nulla lo prova' },
};
type Told = keyof typeof WORDS;
const told = (result: RunResult | null | undefined): result is Told => !!result && result in WORDS;

/** What a keeper's look or a test shows is left out: a look that stops is said once, as the project keeper's. */
export const roleStalls = ({ roles }: RoleTimes): Stall[] =>
  ROLES.flatMap((r) => {
    const last = roles[r.id];
    if (!r.seen || !('record' in r.seen.evidence) || !told(last?.result)) return [];
    // A failed job is told by the job itself; a round of the researcher or the estimator by nobody else.
    if (last.result === 'failed' && !['research', 'new-hours'].includes(r.seen.evidence.record)) return [];
    // One that is not proven may get its proof with the next run: it counts from when it was first seen so.
    const since = last.result !== 'unproven' && last.since ? { since: last.since } : {};
    return [
      {
        key: `role:${r.id}`,
        kind: 'role' as const,
        ...since,
        what: [r.id, last.result, ...(last.why ? [last.why] : [])],
      },
    ];
  });

export function roleLine([id, result, why]: readonly string[], when: string, language: DateLanguage): string {
  const name = ROLES.find((r) => r.id === id)?.name[language] ?? id;
  const said = WORDS[result as Told]?.[language] ?? result;
  // Its own words end with a point or without one.
  const because = why ? `: ${inLanguage(why, language).replace(/\.$/, '')}` : '';
  return `${name}: ${said}, ${language === 'it' ? 'da' : 'since'} ${when}${because}.`;
}

/**
 * The last runs now, and with the `index` whether each purpose is reached (F-256-T51); each commit a reading names is looked up in the
 * live index's clone.
 */
export async function roleTimesNow(
  db: DatabaseSync,
  projects: readonly string[],
  limits: RepairLimits = {},
  index?: () => Promise<LiveIndexGraphView>,
  now = new Date(),
  clones = INDEX_CLONES,
): Promise<RoleTimes> {
  const known = new Set<string>();
  await Promise.all(
    readCommits(db).map(async ({ project, main }) => {
      if (!/^[0-9a-f]{40}$/.test(main)) return;
      const there = inClone(clones, project, 'cat-file', '-e', `${main}^{commit}`);
      await there.then(
        () => known.add(`${project} ${main}`),
        () => undefined,
      );
    }),
  );
  const commit = (project: string, sha: string) => known.has(`${project} ${sha}`);
  const outside = silentRunOf(db);
  const times = readRoleTimes(db, { now, projects, limits, commit, ...(outside ? { outside } : {}) });
  if (!index) return times;
  const facts = readPurposeFacts(db, await index().catch(() => null), now);
  return { ...times, purposes: rolePurposes(ROLES, times.roles, facts, now), purposeLimits: 'proposed' };
}
