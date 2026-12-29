import { codingRunsQuery } from './coding-job-history.ts';
import { readJobPress } from './job-press.ts';
import { validCodingJobId } from './coding-job-view.ts';
import { validatePlacesRequest } from './failure-links.ts';
import { MAX_FAILURE_PLACES_BODY } from './failure-places.ts';
import { parseRunnerEvents } from './job-events.ts';
import { externalAgentJobs } from './running-agents.ts';
import { laneStretch } from './work-lanes.ts';
import type { RouteContext } from './server-route-context.ts';

/** One area's routes, in the order server.ts tried them: true when this module answered. */
export async function handleCodingRoutes(c: RouteContext): Promise<boolean> {
  const { store, options, req, res, url, path, host, reply, body, root, bearer, sessions, devices, counters } = c;
  if (req.method === 'GET' && path === '/api/coding/jobs') {
    // F-090-T10: the newest coding jobs this service ran, for the live output on the dashboard.
    // B-368-T03: and the agents outside NERV's runner that said they run, read-only, until `nerv queue N end`.
    reply(200, {
      jobs: [
        ...(store.codingJobList ? await store.codingJobList() : []),
        ...externalAgentJobs(store.queueBatches?.() ?? []),
        // B-368-T04: and any agent that registered itself with `nerv agent start`, until it ends or goes silent.
        ...(store.outsideAgentJobs?.() ?? []),
      ],
    });
  } else if (req.method === 'POST' && path === '/api/coding/press') {
    // F-216-T11: the owner's own press starts a coding job without a card: from the page or a paired phone, never
    // with the admin token that commands on this computer use, nor from another web page.
    if (options.native || root) {
      reply(403, { error: 'Only the page or a paired phone can press this: a command makes an approval card.' });
      return true;
    }
    const { origin } = req.headers;
    if (origin && URL.parse(origin)?.host !== host) {
      options.onAttack?.(`${req.method} ${path} from ${origin.slice(0, 60)}`);
      reply(403, { error: 'Not from this page.' });
      return true;
    }
    if ((req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase() !== 'application/json') {
      reply(415, { error: 'Send JSON (Content-Type: application/json).' });
      return true;
    }
    if (!store.pressJob) {
      reply(503, { error: 'Coding jobs unavailable.' });
      return true;
    }
    const press = readJobPress(await body(req, 16_384), sessions.has(bearer) ? 'dashboard' : 'phone');
    reply(200, await store.pressJob(press));
  } else if (req.method === 'GET' && path === '/api/coding/lanes') {
    // F-276-T02: a lane per queue, per outside agent and per Antigravity job over a stretch of at most seven days.
    try {
      const { from, to } = laneStretch(url.searchParams, new Date());
      if (store.workLanes) reply(200, store.workLanes(from, to));
      else reply(503, { error: 'Coding jobs unavailable.' });
    } catch (e) {
      reply(400, { error: (e as Error).message });
    }
  } else if (req.method === 'GET' && path === '/api/coding/runs') {
    // F-216-T08: every run NERV keeps, a page at a time, newest first, with search and filters.
    let query: ReturnType<typeof codingRunsQuery> | undefined;
    try {
      query = codingRunsQuery(url.searchParams);
    } catch (e) {
      reply(400, { error: (e as Error).message });
    }
    if (query) {
      if (store.codingRuns) reply(200, await store.codingRuns(query));
      else reply(503, { error: 'Coding jobs unavailable.' });
    }
  } else if (req.method === 'GET' && /^\/api\/coding\/jobs\/[^/]+\/output$/.test(path)) {
    // F-090-T10: a job's live output as server-sent events, redacted and bounded, from `after` (a reload resumes).
    // F-216-T02: and its actions, all that are kept on connect, then each new or changed one.
    const jobId = decodeURIComponent(path.split('/')[4]!);
    const after = Number(url.searchParams.get('after') ?? 0);
    if (!validCodingJobId(jobId)) reply(400, { error: 'Invalid job id.' });
    else if ([...url.searchParams.keys()].some((k) => k !== 'after') || !Number.isSafeInteger(after) || after < 0)
      reply(400, { error: 'after must be a whole number of characters.' });
    else if (!store.codingJobOutput) reply(503, { error: 'Coding jobs unavailable.' });
    else if (!(await store.codingJobOutput(jobId, after))) reply(404, { error: 'No such coding job.' });
    else if (counters.outputStreams >= 8) reply(503, { error: 'Job output stream capacity reached.' });
    else {
      const authorized = () => root || sessions.has(bearer) || devices.has(bearer);
      counters.outputStreams++;
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-store',
        'X-Accel-Buffering': 'no',
      });
      res.setTimeout(0);
      res.write(': connected\n\n');
      let offset = after;
      let seen = 0;
      let told = false;
      let misses = 0;
      let quiet = Date.now();
      let busy = false;
      const timer = setInterval(async () => {
        if (busy) return;
        busy = true;
        try {
          if (!authorized() || res.writableLength > 262144) return void res.destroy();
          const read = await store.codingJobOutput!(jobId, offset);
          if (!read) return void res.end();
          let more = false;
          // Actions that cannot be read now are asked for again next time, five times at most once the job has
          // ended: the words go on, and the end comes.
          try {
            do {
              more = false;
              const part = await store.codingJobActions?.(jobId, seen);
              misses = 0;
              if (!part || (told && !part.actions.length)) break;
              more = part.more;
              told = true;
              seen = part.cursor;
              quiet = Date.now();
              res.write(`event: actions\ndata: ${JSON.stringify(part)}\n\n`);
            } while (more && res.writableLength < 131072);
          } catch {
            more = ++misses < 5;
          }
          if (read.text || read.offset !== offset) {
            offset = read.offset;
            quiet = Date.now();
            res.write(`event: output\ndata: ${JSON.stringify(read)}\n\n`);
          } else if (Date.now() - quiet >= 10000) {
            quiet = Date.now();
            res.write(': heartbeat\n\n');
          }
          if (read.done && !more) {
            res.write('event: end\ndata: {}\n\n');
            res.end();
          }
        } catch {
          res.destroy();
        } finally {
          busy = false;
        }
      }, 500);
      res.once('close', () => {
        clearInterval(timer);
        counters.outputStreams--;
      });
    }
  } else if (req.method === 'GET' && /^\/api\/coding\/jobs\/[^/]+\/changes(\/\d{1,6})?$/.test(path)) {
    // F-216-T04: a job's changed files, then one of them, by its place in that list, as its two texts.
    const [, , , , id, , n] = path.split('/');
    const jobId = decodeURIComponent(id!);
    const head = url.searchParams.get('head') ?? '';
    if (!validCodingJobId(jobId)) reply(400, { error: 'Invalid job id.' });
    else if (!store.codingJobChanges || !store.codingJobFile) reply(503, { error: 'Coding jobs unavailable.' });
    else if (n === undefined) {
      const changes = await store.codingJobChanges(jobId);
      reply(changes ? 200 : 404, changes ?? { error: 'No such coding job.' });
    } else if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(head)) reply(400, { error: 'head must be a full commit.' });
    else {
      const file = await store.codingJobFile(jobId, head, Number(n));
      if (file === 'moved') reply(409, { error: 'The job has a newer commit: read its changes again.' });
      else reply(file ? 200 : 404, file ?? { error: 'No such changed file.' });
    }
  } else if (req.method === 'POST' && /^\/api\/coding\/jobs\/[^/]+\/explain$/.test(path)) {
    // F-216-T13: what a job's change does, in plain words from a local model; it reads only.
    const jobId = decodeURIComponent(path.split('/')[4]!);
    if (!validCodingJobId(jobId)) reply(400, { error: 'Invalid job id.' });
    else if (!store.explainCodingJob) reply(503, { error: 'Coding jobs unavailable.' });
    else {
      const answer = await store.explainCodingJob(jobId, await body(req, 2000));
      if (answer === 'moved') reply(409, { error: 'The job has a newer commit: read its changes again.' });
      else reply(answer ? 200 : 404, answer ?? { error: 'No such coding job.' });
    }
  } else if (req.method === 'POST' && /^\/api\/coding\/jobs\/[^/]+\/places$/.test(path)) {
    // F-216-T15: resolves untrusted failure paths against the job's own commit into safe link targets.
    const jobId = decodeURIComponent(path.split('/')[4]!);
    if (!validCodingJobId(jobId)) reply(400, { error: 'Invalid job id.' });
    else if (!store.codingJobPlaces) reply(503, { error: 'Coding jobs unavailable.' });
    else {
      const paths = validatePlacesRequest(await body(req, MAX_FAILURE_PLACES_BODY));
      const filesReady = c.filesReady();
      const filePlaces = filesReady ? options.files!().projects.map((p) => `project:${p.id}`) : [];
      const resolved = await store.codingJobPlaces(jobId, paths, { filesReady, filePlaces });
      reply(resolved ? 200 : 404, resolved ?? { error: 'No such coding job.' });
    }
  } else if (req.method === 'GET' && /^\/api\/coding\/jobs\/[^/]+$/.test(path)) {
    // F-090-T11: read-only job view data (PR, checks, comments, diff, rendered docs, file tree).
    const jobId = decodeURIComponent(path.slice('/api/coding/jobs/'.length));
    if (!validCodingJobId(jobId)) reply(400, { error: 'Invalid job id.' });
    else if (!store.codingJobView) reply(503, { error: 'Coding jobs unavailable.' });
    else {
      const view = await store.codingJobView(jobId);
      if (view) {
        const job = (await store.codingJobList?.())?.find((j) => j.jobId === jobId || j.worktreeJob === jobId);
        const reason = job && parseRunnerEvents(job.agent, []).reason;
        const actions = reason ? { parsed: false, reason } : { parsed: true };
        reply(200, { ...view, ...(job ? { actions } : {}) });
      } else reply(404, { error: 'No such coding job.' });
    }
  } else {
    return false;
  }
  return true;
}
