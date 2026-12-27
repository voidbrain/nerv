import { DEFAULT_QUEUE_RUNNER } from './queue-runs.ts';
import { queueAgents } from './queue-agents.ts';
import { queueTerms } from './queue-setting.ts';
import { RpcFault, SETTING_CHANGED } from './rpc.ts';
import { readConfig } from './config.ts';
import { parseGoOn } from './window-hold.ts';
import { readUsage } from './usage-read.ts';
import type { RouteContext } from './server-route-context.ts';

/** One area's routes, in the order server.ts tried them: true when this module answered. */
export async function handleQueueRoutes(c: RouteContext): Promise<boolean> {
  const { store, options, req, url, path, reply, body, root, bearer, sessions, usageStore, lastLines } = c;
  if (req.method === 'GET' && path === '/api/usage') {
    // F-170-T06: each provider's allowance windows for the header's usage rings (project-harness:F-048 snapshots).
    if (url.search) throw new Error('Unknown usage query.');
    reply(200, await readUsage(store, usageStore()));
  } else if (path === '/api/queues/window') {
    // F-268-T07: Go on anyway past 90% of a subscription's window, or its end: the owner's page or phone session.
    if (req.method !== 'POST') {
      reply(405, { error: 'Method not allowed.' });
      return true;
    }
    if (root) {
      reply(403, { error: 'Go on anyway is pressed on the page or the phone, not with the admin token.' });
      return true;
    }
    if (!store.saveQueueGoOn) {
      reply(404, { error: 'Queue state unavailable.' });
      return true;
    }
    const go = parseGoOn(await body(req, 200));
    try {
      await store.saveQueueGoOn(go, sessions.has(bearer) ? 'page' : 'phone');
    } catch (e) {
      if (!(e instanceof RpcFault) || e.code !== SETTING_CHANGED) throw e;
      reply(409, { error: e.message });
      return true;
    }
    reply(200, { ok: true });
    void store.queuesSaved?.(false).catch(() => console.error('Queue supervisor tick failed.'));
  } else if (path === '/api/queues/controls') {
    // F-164-T93: Pause, Stop and Resume per queue, Pause all and Resume all (a change: owner session; the admin token
    // only pauses and stops).
    if (url.search) throw new Error('Unknown queue controls query.');
    if (!store.queueControls || !store.queueControl) {
      reply(404, { error: 'Queue state unavailable.' });
      return true;
    }
    if (req.method === 'GET')
      reply(200, {
        controls: store.queueControls(),
        spend: store.queueSpend?.() ?? [],
        credit: store.creditLimits?.() ?? null,
      });
    else if (req.method === 'POST') {
      const b = await body(req, 200);
      const action = b.action;
      if (
        Object.keys(b).some((k) => k !== 'queue' && k !== 'action') ||
        (action !== 'pause' && action !== 'stop' && action !== 'resume' && action !== 'remove') ||
        !(b.queue === 'all' || (Number.isInteger(b.queue) && (b.queue as number) >= 1 && (b.queue as number) <= 8))
      )
        throw new Error('Give a queue (a number or "all") and an action: pause, stop, resume or remove.');
      // F-268-T03: a queue's approval outlives Pause and Stop, so Resume starts work with no card, as a Save does.
      // F-185-T43: Remove gives the queue's steps away, so it is the owner's too.
      if (root && action === 'remove') {
        reply(403, { error: 'Not removed: press Remove on the page; the admin token only pauses and stops.' });
        return true;
      }
      if (root && action === 'resume') {
        reply(403, {
          error: 'Not resumed: press Resume on the page or the phone; the admin token only pauses and stops.',
        });
        return true;
      }
      reply(200, { controls: await store.queueControl(b.queue as number | 'all', action) });
    } else reply(405, { error: 'Method not allowed.' });
  } else if (req.method === 'POST' && /^\/api\/queues\/\d{1,2}\/next$/.test(path)) {
    // F-185-T14: the queue's next batch once its batch is closed (admin token or owner session: a POST). NERV freezes
    // the same batch by itself, and a paused or unsaved queue still starts nothing, so the token gains nothing here.
    if (url.search) throw new Error('Unknown next batch query.');
    if (!store.queueNext) {
      reply(404, { error: 'Queue state unavailable.' });
      return true;
    }
    reply(200, await store.queueNext(Number(path.split('/')[3])));
  } else if (/^\/api\/queues\/(nights|\d{1,2}\/(night|drafts|confirm))$/.test(path)) {
    // F-170-T15: night queues (a numbered queue marked night): its settings, its drafts (Run at night, Remove) and
    // Confirm batch; every change needs an owner session: on a saved queue they choose what starts with no card.
    if (!store.queues) {
      reply(404, { error: 'Queue state unavailable.' });
      return true;
    }
    if (root && req.method !== 'GET') {
      reply(403, { error: 'Night queues are changed on the page or the phone, not with the admin token.' });
      return true;
    }
    const queues = store.queues();
    const [, , , n, what] = path.split('/');
    const queue = Number(n);
    const step = url.searchParams.get('step');
    if ([...url.searchParams.keys()].some((k) => k !== 'step' || what !== 'drafts' || req.method !== 'DELETE'))
      throw new Error('Unknown night queue query.');
    if (req.method === 'GET' && n === 'nights') reply(200, { nights: queues.nightPlans() });
    else if (req.method === 'PUT' && what === 'night')
      reply(200, { night: queues.setNight(queue, await body(req, 2000)) });
    else if (req.method === 'DELETE' && what === 'night') {
      queues.clearNight(queue);
      reply(200, { nights: queues.nightPlans() });
    } else if (req.method === 'POST' && what === 'drafts') {
      const b = await body(req, 2000);
      if (Object.keys(b).some((k) => k !== 'step')) throw new Error('A draft takes a step.');
      reply(200, { drafts: queues.addDraft(queue, b.step as string) });
    } else if (req.method === 'DELETE' && what === 'drafts' && step !== null)
      reply(200, { drafts: queues.removeDraft(queue, step) });
    else if (req.method === 'POST' && what === 'confirm' && store.queueConfirm)
      reply(200, { batch: await store.queueConfirm(queue) });
    else reply(405, { error: 'Method not allowed.' });
  } else if (req.method === 'GET' && path === '/api/queues/health') {
    // B-441-T01: each queue's health: idle after 10 minutes on with a batch and no job, with its cause and action.
    if (url.search) throw new Error('Unknown queue health query.');
    if (!store.queueHealth) {
      reply(404, { error: 'Queue health unavailable.' });
      return true;
    }
    reply(200, { queues: store.queueHealth() });
  } else if (req.method === 'GET' && path === '/api/queues/agents') {
    // F-174-T07: each queue's runner, model, step and last words, for the agents panel while it is open.
    if (url.search) throw new Error('Unknown queue agents query.');
    if (!store.queueHealth) {
      reply(404, { error: 'Queue health unavailable.' });
      return true;
    }
    const now = new Date(options.clock ? options.clock() : Date.now());
    const settings = store.forecastSettings?.().get() ?? {};
    const nights = store.queues?.().nightPlans() ?? [];
    const home = (store as { home?: string }).home;
    const config = home ? readConfig(home) : undefined;
    // F-185-T43: a removed queue has no row on the page.
    const removed = new Set(store.queueControls?.().flatMap((c) => (c.removed ? [c.queue] : [])));
    const agents = queueAgents(
      store.queueHealth().filter((h) => !removed.has(h.queue)),
      (await store.codingJobList?.()) ?? [],
      (queue) =>
        nights.find((n) => n.queue === queue) ??
        queueTerms(settings, queue, now, config?.queueRunner ?? DEFAULT_QUEUE_RUNNER, config?.models?.local?.model),
    );
    lastLines.keep(agents.flatMap((a) => (a.jobId ? [a.jobId] : [])));
    const line = async (jobId: string | null) => (jobId ? await lastLines.of(jobId) : null);
    reply(200, { agents: await Promise.all(agents.map(async (a) => ({ ...a, line: await line(a.jobId) }))) });
  } else if (req.method === 'GET' && path === '/api/queues') {
    // F-164-T12: each queue's closed batch and its next step, a preview.
    if ([...url.searchParams.keys()].some((k) => k !== 'count')) throw new Error('Unknown queues query.');
    if (!store.queuePreview) {
      reply(404, { error: 'Queues unavailable.' });
      return true;
    }
    reply(200, await store.queuePreview(Number(url.searchParams.get('count') ?? 1)));
  } else if (req.method === 'GET' && path === '/api/stalls') {
    // F-191-T16: the stall notices said (src/stall-watch.ts), for the top of Your turn, in the page's language.
    const language = url.searchParams.get('language');
    if ([...url.searchParams.keys()].some((k) => k !== 'language') || (language !== 'en' && language !== 'it'))
      throw new Error('Give only ?language=en or ?language=it.');
    if (!store.stalls) {
      reply(404, { error: 'Stall notices unavailable.' });
      return true;
    }
    reply(200, store.stalls(language));
  } else if (req.method === 'GET' && path === '/api/agenda') {
    // F-171-T01: the agenda of the day.
    if (url.search) throw new Error('Unknown agenda query.');
    if (!store.agenda) {
      reply(404, { error: 'Agenda unavailable.' });
      return true;
    }
    reply(200, await store.agenda());
  } else {
    return false;
  }
  return true;
}
