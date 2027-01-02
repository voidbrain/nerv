/** The Landing zone's reader with what NERV's own database knows of its pull requests, read on another connection. */
import type { DatabaseSync } from 'node:sqlite';
import { LandingZoneReader, readOwnLandings, type LandingZoneView } from './landing-zone.ts';
import { notLanded } from './not-landed.ts';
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

/** F-191-T30: read at every view: who has a PR changes while gh's lists are kept. */
export const withNotLanded = (view: LandingZoneView, db: DatabaseSync | null): LandingZoneView =>
  view.state === 'ready' ? { ...view, notLanded: notLanded(db) } : view;
