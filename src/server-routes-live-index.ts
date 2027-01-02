import { ownerApproval } from './batch-river.ts';
import { DEFAULT_QUEUE_RUNNER } from './queue-runs.ts';
import { parseQueueSetting, queueTerms } from './queue-setting.ts';
import { RpcFault, SETTING_CHANGED } from './rpc.ts';
import { readConfig } from './config.ts';
import { applyGapDecisions } from './gap-decisions.ts';
import { applyFindingDecisions } from './finding-decisions.ts';
import { servedTiers } from './step-tier.ts';
import { readRulesMap } from './rules-map.ts';
import { stepLandings } from './step-landing.ts';
import type { DatabaseSync } from 'node:sqlite';
import { KeeperStore } from './keeper.ts';
import type { Plan } from './planner.ts';
import type { RoleTimes } from './role-times.ts';
import type { RouteContext } from './server-route-context.ts';
import type { LiveIndexHealthView } from './workshop-health.ts';

/** F-256-T14: the health last answered: the page reads it first, so the rules map does not ask the index again. */
const lastHealth = new WeakMap<object, LiveIndexHealthView>();

/** One area's routes, in the order server.ts tried them: true when this module answered. */
export async function handleLiveIndexRoutes(c: RouteContext): Promise<boolean> {
  const { store, options, req, url, path, reply, body, root, bearer, sessions, fromIndex } = c;
  if (req.method === 'GET' && path === '/api/live-index') {
    if (url.search) throw new Error('Unknown live index query.');
    if (!store.liveIndex) {
      reply(404, { error: 'Live index unavailable.' });
      return true;
    }
    reply(200, await fromIndex('status', '', () => store.liveIndex!()));
  } else if (req.method === 'GET' && path === '/api/live-index/graph') {
    const allowed = new Set(['repo', 'lane', 'area', 'target', 'part']);
    const query: import('./live-index.ts').LiveIndexGraphQuery = {};
    let part: 'open' | 'done' | undefined;
    const label = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
    const ref = /^[a-z][a-z0-9-]*:[A-Z]+-\d+(?:-T\d+)?$/;
    for (const [k, v] of url.searchParams.entries()) {
      if (!allowed.has(k)) {
        reply(400, { error: `Unknown work graph query parameter: ${k}.` });
        return true;
      }
      if (!v) continue;
      if (k === 'part') {
        // F-214-T02: the open or the done steps alone; without it, every step.
        if (v !== 'open' && v !== 'done') {
          reply(400, { error: 'part must be open or done.' });
          return true;
        }
        part = v;
      } else if (k === 'target') {
        if (!ref.test(v)) {
          reply(400, { error: 'target must be repo:ID.' });
          return true;
        }
        query.target = v;
      } else {
        if (!label.test(v) || v.length > 40) {
          reply(400, { error: `${k} must be a lowercase kebab label (up to 40 chars).` });
          return true;
        }
        query[k as 'repo' | 'lane' | 'area'] = v;
      }
    }
    if (!store.liveIndexGraph) {
      reply(404, { error: 'Work graph unavailable.' });
      return true;
    }
    reply(
      200,
      await fromIndex('graph', JSON.stringify({ ...query, part }, [...Object.keys(query), 'part'].sort()), () =>
        store.liveIndexGraph!(query, part, true),
      ),
    );
  } else if (req.method === 'GET' && path === '/api/live-index/areas') {
    if (!store.liveIndexAreas) {
      reply(404, { error: 'Areas unavailable.' });
      return true;
    }
    reply(200, await fromIndex('areas', '', () => store.liveIndexAreas!()));
  } else if (req.method === 'GET' && path === '/api/live-index/health') {
    // F-166-T02: the Workshop's Summary tab, through the index's project_health read grant.
    if (url.search) throw new Error('Unknown health query.');
    if (!store.liveIndexHealth) {
      reply(404, { error: 'Project health unavailable.' });
      return true;
    }
    const view = await fromIndex('health', '', () => store.liveIndexHealth!());
    lastHealth.set(store, view);
    // F-166-T18: each finding with its key and the owner's decision on it.
    reply(200, store.findingDecisions ? applyFindingDecisions(view, store.findingDecisions().list()) : view);
  } else if (req.method === 'GET' && path === '/api/live-index/rules') {
    // F-256-T14: every project's rules with what stands behind each, from the live index's clones.
    if (url.search) throw new Error('Unknown rules query.');
    if (!store.liveIndexHealth) {
      reply(404, { error: 'Rules map unavailable.' });
      return true;
    }
    const health = lastHealth.get(store) ?? (await fromIndex('health', '', () => store.liveIndexHealth!()));
    const home = (store as { home?: string }).home;
    const known = (home ? (readConfig(home).codingRepos ?? []) : []).map((r) => r.id);
    // F-256-T14: and what each project's keeper found, with since when; none without a keeper.
    const db = (store as { laneDb?: () => DatabaseSync }).laneDb?.();
    const keepers = db ? new KeeperStore(db).view(new Date()) : null;
    reply(200, await readRulesMap({ health, known, clones: options.indexClones, keepers }));
  } else if (req.method === 'GET' && path === '/api/live-index/roles') {
    // F-256-T15: when each role and duty of src/keeper-duties.ts was last seen done.
    if (url.search) throw new Error('Unknown roles query.');
    const { roleTimes } = store as { roleTimes?: () => Promise<RoleTimes> };
    if (!roleTimes) {
      reply(404, { error: 'The times of the roles are unavailable.' });
      return true;
    }
    reply(200, await roleTimes());
  } else if (req.method === 'GET' && path === '/api/live-index/plan') {
    // F-256-T17: the planner's newest proposals; null before its first round.
    if (url.search) throw new Error('Unknown plan query.');
    const { plan } = store as { plan?: () => Plan | null };
    if (!plan) {
      reply(404, { error: 'The proposals are unavailable.' });
      return true;
    }
    reply(200, { plan: plan() });
  } else if (req.method === 'GET' && path === '/api/github/pr') {
    // F-191-T05: one PR's state for its buttons, from gh on a solution repository in the coding allowlist.
    const repo = url.searchParams.get('repo') ?? '';
    const pr = Number(url.searchParams.get('pr'));
    if (
      [...url.searchParams.keys()].some((k) => k !== 'repo' && k !== 'pr') ||
      !/^[a-z][a-z0-9-]{0,59}$/.test(repo) ||
      !Number.isSafeInteger(pr) ||
      pr < 1
    )
      throw new Error('Send ?repo=<repository>&pr=<number>.');
    if (!store.githubPr) {
      reply(404, { error: 'PR state unavailable.' });
      return true;
    }
    reply(200, await store.githubPr(repo, pr));
  } else if (req.method === 'GET' && path === '/api/landing-zone') {
    // F-191-T03: the merge trains in flight and landed in the last day, for the river's Landing zone.
    if (url.search) throw new Error('Unknown landing zone query.');
    if (!store.landingZone) {
      reply(404, { error: 'Landing zone unavailable.' });
      return true;
    }
    reply(200, await store.landingZone());
  } else if (req.method === 'GET' && path === '/api/live-index/merged') {
    // F-149-T06: the Summary's merged PRs, through the index's work_stats read grant.
    if (url.search) throw new Error('Unknown merged PRs query.');
    if (!store.liveIndexMerged) {
      reply(404, { error: 'Merged PRs unavailable.' });
      return true;
    }
    reply(200, await fromIndex('merged', '', () => store.liveIndexMerged!()));
  } else if (req.method === 'GET' && path === '/api/live-index/landing') {
    // F-170-T24: the forecast's landing time after each batch, through the index's trend_stats read grant.
    if (url.search) throw new Error('Unknown landing query.');
    if (!store.liveIndexLanding) {
      reply(404, { error: 'Landing time unavailable.' });
      return true;
    }
    reply(200, await fromIndex('landing', '', () => store.liveIndexLanding!()));
  } else if (req.method === 'GET' && path === '/api/live-index/gaps') {
    // F-166-T05: the Summary tab's Gap review, through the index's gap_review read grant.
    if (url.search) throw new Error('Unknown gaps query.');
    if (!store.liveIndexGaps) {
      reply(404, { error: 'Gap review unavailable.' });
      return true;
    }
    const view = await fromIndex('gaps', '', () => store.liveIndexGaps!());
    // F-166-T17: as the owner left it: declined proposals gone, accepted ones with their PR.
    reply(200, store.gapDecisions ? applyGapDecisions(view, store.gapDecisions().list()) : view);
  } else if (path === '/api/live-index/gap-decisions') {
    // F-166-T17: Decline hides a Gap review proposal while its evidence is unchanged; Accept goes through
    // solution.new_record_pr, which keeps the PR.
    if (url.search) throw new Error('Unknown gap decisions query.');
    if (!store.gapDecisions) {
      reply(404, { error: 'Gap decisions unavailable.' });
      return true;
    }
    const decisions = store.gapDecisions();
    if (req.method === 'GET') reply(200, { decisions: decisions.list() });
    else if (req.method === 'PUT') reply(200, { decision: decisions.decline(await body(req, 4000)) });
    else reply(405, { error: 'Method not allowed.' });
  } else if (path === '/api/live-index/finding-decisions') {
    // F-166-T18: declined findings are kept at once, with their reasons; accepted ones go through
    // solution.new_record_pr (multi-record form), which keeps the PR.
    if (url.search) throw new Error('Unknown finding decisions query.');
    if (!store.findingDecisions) {
      reply(404, { error: 'Finding decisions unavailable.' });
      return true;
    }
    const decisions = store.findingDecisions();
    if (req.method === 'GET') reply(200, { decisions: decisions.list() });
    else if (req.method === 'PUT') reply(200, { decisions: decisions.decline(await body(req, 40000)) });
    else reply(405, { error: 'Method not allowed.' });
  } else if (path === '/api/live-index/forecast-settings') {
    // F-170-T10: queues, hours a day, the night queue and kept sessions, shared by every device.
    if (url.search) throw new Error('Unknown forecast settings query.');
    if (!store.forecastSettings) {
      reply(404, { error: 'Forecast settings unavailable.' });
      return true;
    }
    if (req.method === 'GET') reply(200, store.forecastSettings().get());
    else if (req.method === 'PUT') {
      // F-268-T03: a whole saved page, maybe an old one, never changes a queue: only queue-setting does.
      reply(200, store.forecastSettings().saveOthers(await body(req, 200000)));
      void store.queuesSaved?.(false).catch(() => console.error('Queue supervisor tick failed.'));
    } else reply(405, { error: 'Method not allowed.' });
  } else if (path === '/api/live-index/queue-setting') {
    // F-268-T03: the owner's Save of the queues is their approval: a page or phone session, never the admin token.
    if (req.method !== 'PUT') {
      reply(405, { error: 'Method not allowed.' });
      return true;
    }
    if (root) {
      reply(403, { error: 'Queues are saved on the page or the phone, not with the admin token.' });
      return true;
    }
    if (!store.saveQueueSetting) {
      reply(404, { error: 'Queue settings unavailable.' });
      return true;
    }
    const setting = parseQueueSetting(await body(req, 40000));
    try {
      const { settings } = await store.saveQueueSetting(setting, sessions.has(bearer) ? 'page' : 'phone');
      reply(200, settings);
    } catch (e) {
      if (!(e instanceof RpcFault) || e.code !== SETTING_CHANGED) throw e;
      reply(409, { error: e.message });
      return true;
    }
    // F-185-T04: the supervisor starts or drains at once.
    void store.queuesSaved?.(true).catch(() => console.error('Queue supervisor tick failed.'));
  } else if (req.method === 'GET' && path === '/api/live-index/queues-ran') {
    // B-283-T02: the average number of queues that ran a day, so the forecast splits the measured speed.
    if (url.search) throw new Error('Unknown queues query.');
    if (!store.queuesRan) {
      reply(404, { error: 'Queue history unavailable.' });
      return true;
    }
    reply(200, { average: store.queuesRan() });
  } else if (req.method === 'GET' && path === '/api/live-index/queue-batches') {
    // F-181-T07: each queue's latest batch from NERV's queue state, so the batch river counts its done steps;
    // F-181-T31: and the batches before them that ended in the last day, for the River's past.
    if (url.search) throw new Error('Unknown queue batches query.');
    if (!store.queueBatches) {
      reply(404, { error: 'Queue state unavailable.' });
      return true;
    }
    // F-185-T12: each batch with the open PR wait before its next step, for the river and the Timeline.
    const now = new Date(options.clock ? options.clock() : Date.now());
    const settings = store.queueHealth ? (store.forecastSettings?.().get() ?? {}) : {};
    const home = (store as { home?: string }).home;
    const config = home ? readConfig(home) : undefined;
    reply(200, {
      // B-602: and, where NERV runs the queues, whether its queue still needs the owner's approval, and the jobs its
      // limit leaves.
      batches: store.queueBatches().map((b) => {
        const grants = store.queueHealth ? store.queues?.().grants : undefined;
        const own = grants?.get(b.queue, b.batch) ?? null;
        const terms = queueTerms(
          settings,
          b.queue,
          now,
          config?.queueRunner ?? DEFAULT_QUEUE_RUNNER,
          config?.models?.local?.model,
        );
        // An opencode-local queue has no approval of its own that counts jobs: each batch asks with a card, and
        // its limit counts the steps started since its Save (B-602-T03).
        const counted = terms.runner !== 'opencode-local';
        const ownLeft = grants && !counted ? grants.runJobsLeft(b.queue, terms.steps) : null;
        const limit = !grants
          ? null
          : counted
            ? grants.jobLimit(b.queue, terms.steps, now)
            : ownLeft === null
              ? null
              : { left: ownLeft, started: [] };
        // The limit binds the jobs of the queue's own approval: a batch started on a card of its own, or run by an
        // agent outside NERV, runs whole while it is on its lane.
        const open = b.steps.some((s) => s.state === 'open');
        const whole = open && ((own?.state === 'approved' && !own.cover) || (!!b.agent && !b.agent.ended));
        // Once the limit is used up only a save asks again.
        const used = limit?.left === 0 && !whole;
        const standing = grants?.standing(b.queue) ?? null;
        const standingLive =
          !!grants &&
          grants.standingLive(standing, now) &&
          standing.runner === terms.runner &&
          standing.model === terms.model;
        const ended = terms.until !== null && terms.until <= now.toISOString();
        const off = settings.queues !== undefined && b.queue > settings.queues;
        const needs = (card: typeof own) =>
          grants && !off ? ownerApproval(card, { runner: terms.runner, standingLive, ended }) : null;
        const approval = used ? null : needs(open ? own : null);
        // The River may know that this batch is over (overQueues): its decided card is not the next batch's. One that
        // still waits is said, over or not.
        const after =
          open && ['approved', 'refused'].includes(own?.state ?? '') && limit?.left !== 0 ? needs(null) : null;
        return {
          ...b,
          prWait: store.queuePrWait?.(b) ?? null,
          ...(approval ? { approval } : {}),
          ...(after ? { approvalAfter: after } : {}),
          ...(grants ? { limit } : {}),
          ...(grants && whole ? { whole: true } : {}),
          ...(grants ? { tiers: servedTiers(own, standingLive ? standing : null) } : {}),
        };
      }),
      past: store.queuePast?.() ?? [],
      // F-239-T02: for a new queue made on the page; none: the owner set no number.
      ...(config?.codingJobsPerRepo === undefined ? {} : { jobsPerRepo: config.codingJobsPerRepo }),
      // F-185-T19: the steps a queue skipped twice in a row, for Your turn.
      skippedTwice: store.queues?.().skippedTwice() ?? [],
      // B-445-T04: each step's latest skip with its mark, for the River's forecast to leave out the ones that hold.
      skipMarks: store.queues?.().skipMarks() ?? [],
    });
  } else if (req.method === 'GET' && path === '/api/live-index/step-landings') {
    // F-238-T01: each done queue step of the river's batches with its PR's state on GitHub, from the Landing zone.
    if (url.search) throw new Error('Unknown step landings query.');
    if (!store.queueBatches || !store.landingZone) {
      reply(404, { error: 'Step landings unavailable.' });
      return true;
    }
    const steps = [...store.queueBatches(), ...(store.queuePast?.() ?? [])].flatMap((b) => b.steps);
    // F-238-T05: a PR a batch names beyond its repository's newest 30 is read on its own.
    const named = stepLandings(steps, []).map((s) => ({ repo: s.landing.repo, pr: s.pr }));
    const zone = await store.landingZone(named);
    if (zone.state !== 'ready') {
      reply(200, { state: 'failed', reason: zone.reason });
      return true;
    }
    reply(200, { state: 'ready', steps: stepLandings(steps, zone.prs) });
  } else if (path === '/api/live-index/baselines') {
    // F-170-T04: the forecast's baselines, saved by hand or on a committed reorder; one read with ?id=.
    if (!store.baselines) {
      reply(404, { error: 'Baselines unavailable.' });
      return true;
    }
    const baselines = store.baselines();
    const id = url.searchParams.get('id');
    if ([...url.searchParams.keys()].some((k) => k !== 'id')) throw new Error('Unknown baselines query.');
    if (req.method === 'GET' && id !== null) {
      if (!/^\d{1,9}$/.test(id)) throw new Error('id names a baseline.');
      reply(200, { baseline: baselines.get(Number(id)) });
    } else if (req.method === 'GET') reply(200, { baselines: baselines.list() });
    else if (req.method === 'POST' && id === null) reply(200, { baseline: baselines.save(await body(req, 400000)) });
    else reply(405, { error: 'Method not allowed.' });
  } else {
    return false;
  }
  return true;
}
