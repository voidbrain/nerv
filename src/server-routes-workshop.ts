import { readReviewTokens } from './review-tokens.ts';
import type { RouteContext } from './server-route-context.ts';

/** One area's routes, in the order server.ts tried them: true when this module answered. */
export async function handleWorkshopRoutes(c: RouteContext): Promise<boolean> {
  const { store, req, url, path, reply, body, fromIndex, waitsForIndex, usageStore } = c;
  if (req.method === 'GET' && path === '/api/live-index/runway') {
    if (!store.liveIndexRunway) {
      reply(404, { error: 'Runway unavailable.' });
      return true;
    }
    reply(200, await fromIndex('runway', '', () => store.liveIndexRunway!()));
  } else if (req.method === 'GET' && path === '/api/live-index/order') {
    // F-150: the solution order the card reorders, read by the coordinator's reorder job (read-only on git).
    if (url.search) throw new Error('Unknown solution order query.');
    if (!store.liveIndexOrder) {
      reply(404, { error: 'Solution order unavailable.' });
      return true;
    }
    reply(200, await fromIndex('order', '', () => store.liveIndexOrder!()));
  } else if (req.method === 'POST' && path === '/api/live-index/order/propose') {
    const waits = waitsForIndex();
    if (waits) {
      reply(409, { error: waits });
      return true;
    }
    // F-150: validates the proposed order against the base the card loaded; the gated PR re-validates at run.
    if (!store.proposeOrder) {
      reply(404, { error: 'Solution order unavailable.' });
      return true;
    }
    reply(200, await store.proposeOrder(await body(req, 40000)));
  } else if (req.method === 'GET' && path === '/api/live-index/record') {
    // F-164-T14: the task panel's record, from any repository, through the index's record_document read grant.
    if ([...url.searchParams.keys()].some((k) => k !== 'ref')) throw new Error('Unknown record query.');
    if (!store.liveIndexRecord) {
      reply(404, { error: 'Records unavailable.' });
      return true;
    }
    const ref = url.searchParams.get('ref');
    reply(200, await fromIndex('record', ref ?? '', () => store.liveIndexRecord!(ref)));
  } else if (req.method === 'GET' && path === '/api/live-index/proposals') {
    // F-164-T11: a step's open proposals, through the index's record_lookup read grant.
    if ([...url.searchParams.keys()].some((k) => k !== 'ref')) throw new Error('Unknown proposals query.');
    if (!store.liveIndexProposals) {
      reply(404, { error: 'Proposals unavailable.' });
      return true;
    }
    const ref = url.searchParams.get('ref');
    reply(200, await fromIndex('proposals', ref ?? '', () => store.liveIndexProposals!(ref)));
  } else if (req.method === 'GET' && path === '/api/live-index/search') {
    // F-169-T01: the Work across projects search box, through the index's search read grant.
    if ([...url.searchParams.keys()].some((k) => !['q', 'kinds', 'fields'].includes(k)))
      throw new Error('Unknown search query.');
    if (!store.liveIndexSearch) {
      reply(404, { error: 'Search unavailable.' });
      return true;
    }
    // F-169-T05: the scope chips, comma lists the search reads on
    const list = (k: string) => url.searchParams.get(k)?.split(',');
    const q = url.searchParams.get('q');
    const scope = { kinds: list('kinds'), fields: list('fields') };
    reply(200, await fromIndex('search', JSON.stringify([q, scope]), () => store.liveIndexSearch!(q, scope)));
  } else if (req.method === 'GET' && path === '/api/live-index/doc') {
    // F-164: the task panel's Markdown, read only from a configured repository, rendered and sanitised.
    if ([...url.searchParams.keys()].some((k) => k !== 'repo' && k !== 'file'))
      throw new Error('Unknown document query.');
    if (!store.workshopDoc) {
      reply(404, { error: 'Documents unavailable.' });
      return true;
    }
    reply(200, store.workshopDoc(url.searchParams.get('repo'), url.searchParams.get('file')));
  } else if (req.method === 'GET' && path === '/api/live-index/mock') {
    // F-181-T34: a feature's approved mock and its latest side-by-side screenshot, from a configured repository.
    if ([...url.searchParams.keys()].some((k) => k !== 'repo' && k !== 'record'))
      throw new Error('Unknown mock query.');
    if (!store.featureMock) {
      reply(404, { error: 'Mocks unavailable.' });
      return true;
    }
    reply(200, store.featureMock(url.searchParams.get('repo'), url.searchParams.get('record')));
  } else if (path === '/api/live-index/views') {
    // F-164: show done and expanded, kept server-side so the Mac and the phone share them.
    if (url.search) throw new Error('Unknown views query.');
    if (!store.workshopViews) {
      reply(404, { error: 'Workshop views unavailable.' });
      return true;
    }
    if (req.method === 'GET') reply(200, store.workshopViews().get());
    else if (req.method === 'PUT') reply(200, store.workshopViews().save(await body(req)));
    else reply(405, { error: 'Method not allowed.' });
  } else if (path === '/api/live-index/order/draft') {
    // F-164: the Workshop's order draft: saved at once, kept across reloads and devices, dropped after commit.
    if (url.search) throw new Error('Unknown order draft query.');
    if (!store.orderDrafts) {
      reply(404, { error: 'Order draft unavailable.' });
      return true;
    }
    const drafts = store.orderDrafts();
    if (req.method === 'GET') reply(200, { draft: drafts.get() });
    else if (req.method === 'PUT') reply(200, { draft: drafts.save(await body(req, 40000)) });
    else if (req.method === 'DELETE') {
      drafts.drop();
      reply(200, { draft: null });
    } else reply(405, { error: 'Method not allowed.' });
  } else if (req.method === 'POST' && path === '/api/live-index/areas/propose') {
    const waits = waitsForIndex();
    if (waits) {
      reply(409, { error: waits });
      return true;
    }
    // F-164-T27: checks an area edit with the coordinator's area-edit job; the gated PRs re-validate at run.
    if (!store.proposeAreaEdit) {
      reply(404, { error: 'Area edits unavailable.' });
      return true;
    }
    reply(200, await store.proposeAreaEdit(await body(req, 8000)));
  } else if (req.method === 'POST' && path === '/api/live-index/explain') {
    // F-169-T06: Explain on a step that waits on the owner, from the local model; it never decides or writes.
    if (!store.explainStep) {
      reply(404, { error: 'Explain unavailable.' });
      return true;
    }
    reply(200, await store.explainStep(await body(req, 2000)));
  } else if (req.method === 'POST' && path === '/api/live-index/gap-explain') {
    if (!store.explainGap) {
      reply(404, { error: 'Explain unavailable.' });
      return true;
    }
    reply(200, await store.explainGap(await body(req, 2000)));
  } else if (req.method === 'POST' && path === '/api/live-index/notes/propose') {
    const waits = waitsForIndex();
    if (waits) {
      reply(409, { error: waits });
      return true;
    }
    // F-169-T04: checks the notes against each repository's origin; the gated PRs write them.
    if (!store.proposeNotes) {
      reply(404, { error: 'Notes PRs unavailable.' });
      return true;
    }
    reply(200, await store.proposeNotes(await body(req, 120000)));
  } else if (req.method === 'POST' && path === '/api/live-index/runners/suggest') {
    // F-185-T03: a runner proposed from the Gauntlet coding pack; it writes nothing, the owner's card does.
    if (!store.suggestRunners) {
      reply(404, { error: 'Runner suggestions unavailable.' });
      return true;
    }
    reply(200, await store.suggestRunners(await body(req, 8000)));
  } else if (req.method === 'POST' && path === '/api/live-index/records/propose') {
    const waits = waitsForIndex();
    if (waits) {
      reply(409, { error: waits });
      return true;
    }
    // F-169-T07: checks the picked project against its origin; the gated PR writes the record.
    if (!store.proposeNewRecord) {
      reply(404, { error: 'New records unavailable.' });
      return true;
    }
    // F-166-T18: one panel's findings fit too.
    reply(200, await store.proposeNewRecord(await body(req, 200000)));
  } else if (req.method === 'GET' && path === '/api/live-index/positions') {
    // F-164-T26: Now pins, area positions and area order, read by the coordinator's reorder job (read-only on git).
    if (url.search) throw new Error('Unknown positions query.');
    if (!store.liveIndexPositions) {
      reply(404, { error: 'Solution positions unavailable.' });
      return true;
    }
    reply(200, await store.liveIndexPositions());
  } else if (req.method === 'POST' && path === '/api/live-index/positions/propose') {
    const waits = waitsForIndex();
    if (waits) {
      reply(409, { error: waits });
      return true;
    }
    // F-164-T26: checks a positions change against origin; the gated PR re-validates at run.
    if (!store.proposePositions) {
      reply(404, { error: 'Solution positions unavailable.' });
      return true;
    }
    reply(200, await store.proposePositions(await body(req, 80000)));
  } else if (path === '/api/live-index/notes') {
    // F-169-T02: the owner's notes on steps: saved at once, shown on the cards.
    if (!store.stepNotes) {
      reply(404, { error: 'Notes unavailable.' });
      return true;
    }
    const notes = store.stepNotes();
    if (req.method === 'DELETE') {
      if ([...url.searchParams.keys()].some((k) => k !== 'ref')) throw new Error('Unknown notes query.');
      notes.drop(url.searchParams.get('ref'));
      reply(200, { notes: notes.list() });
    } else if (url.search) throw new Error('Unknown notes query.');
    else if (req.method === 'GET') reply(200, { notes: notes.list() });
    else if (req.method === 'PUT') reply(200, { note: notes.save(await body(req, 8000)) });
    else reply(405, { error: 'Method not allowed.' });
  } else if (path === '/api/live-index/review-marks') {
    // F-166-T10: the owner's mark on a review result (F-166-T36: Evaluated), kept per result document and run day.
    if (url.search) throw new Error('Unknown review marks query.');
    if (!store.reviewMarks) {
      reply(404, { error: 'Review marks unavailable.' });
      return true;
    }
    const marks = store.reviewMarks();
    // F-166-T21: with the counted review jobs of the private work-usage store, for the tokens measure; F-192-T24:
    // the large reviews of the last 24 hours; F-166-T36: and the accepted findings' measures.
    if (req.method === 'GET')
      reply(200, {
        marks: marks.list(),
        tokens: readReviewTokens(usageStore()),
        large: marks.large(),
        measures: store.findingDecisions?.().measures() ?? [],
      });
    else if (req.method === 'PUT') reply(200, { mark: marks.save(await body(req, 4000)) });
    else reply(405, { error: 'Method not allowed.' });
  } else if (path === '/api/live-index/positions/draft') {
    // F-164-T26: the positions draft: saved at once, kept across reloads and devices, dropped after commit.
    if (url.search) throw new Error('Unknown positions draft query.');
    if (!store.positionsDrafts) {
      reply(404, { error: 'Positions draft unavailable.' });
      return true;
    }
    const drafts = store.positionsDrafts();
    if (req.method === 'GET') reply(200, { draft: drafts.get() });
    else if (req.method === 'PUT') reply(200, { draft: drafts.save(await body(req, 80000)) });
    else if (req.method === 'DELETE') {
      drafts.drop();
      reply(200, { draft: null });
    } else reply(405, { error: 'Method not allowed.' });
  } else {
    return false;
  }
  return true;
}
