/** The Landing zone's reader with what NERV's own database knows of its pull requests, read on another connection. */
import type { DatabaseSync } from 'node:sqlite';
import { LandingZoneReader, readOwnLandings } from './landing-zone.ts';
import { readByNerv } from './pr-reviews.ts';
import { storedReviewClass } from './pr-threads.ts';

export function landingReader(db: () => DatabaseSync | null): LandingZoneReader {
  return new LandingZoneReader(
    undefined,
    undefined,
    undefined,
    // F-191-T13: NERV's own landings show before a lander holds their repository, and a change re-reads.
    () => readOwnLandings(db()),
    // F-241-T03: the review class kept when NERV opened a PR; undefined for another.
    (repo, pr) => storedReviewClass(db(), repo, pr),
    undefined,
    (repo, pr) => readByNerv(db(), repo, pr),
  );
}
