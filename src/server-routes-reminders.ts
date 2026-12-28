import type { RouteContext } from './server-route-context.ts';

/** One area's routes, in the order server.ts tried them: true when this module answered. */
export async function handleReminderRoutes(c: RouteContext): Promise<boolean> {
  const { store, req, url, path, reply, body, root, bearer, devices } = c;
  if (req.method === 'GET' && path === '/api/reminders/pending') reply(200, await store.pendingReminders());
  else if (req.method === 'GET' && path === '/api/reminders') {
    const p = await store.reminderPage(0, 50);
    if (p.next) throw new Error('History requires /api/reminders/page.');
    reply(
      200,
      p.items.sort((a, b) => a.due.localeCompare(b.due)),
    );
  } else if (req.method === 'POST' && path === '/api/reminders') {
    const b = await body(req);
    if (
      typeof b.title !== 'string' ||
      typeof b.due !== 'string' ||
      Object.keys(b).some((k) => !['title', 'due', 'kind', 'end'].includes(k)) ||
      (b.kind !== undefined && typeof b.kind !== 'string') ||
      (b.end !== undefined && b.end !== null && typeof b.end !== 'string')
    )
      throw new Error('Title and due are required.');
    reply(
      201,
      await store.add(b.title, b.due, new Date(), {
        ...(b.kind !== undefined ? { kind: b.kind as string } : {}),
        ...(b.end !== undefined ? { end: b.end as string | null } : {}),
      }),
    );
  } else if (req.method === 'PATCH' && /^\/api\/reminders\/[a-f0-9-]+$/.test(path)) {
    const b = await body(req);
    if (
      !Object.keys(b).length ||
      Object.keys(b).some((k) => !['title', 'due', 'kind', 'end'].includes(k)) ||
      (b.title !== undefined && typeof b.title !== 'string') ||
      (b.due !== undefined && typeof b.due !== 'string') ||
      (b.kind !== undefined && typeof b.kind !== 'string') ||
      (b.end !== undefined && b.end !== null && typeof b.end !== 'string')
    )
      throw new Error('Give a new title and/or a new due time.');
    const r = await store.update(path.split('/').at(-1)!, {
      ...(b.title !== undefined ? { title: b.title as string } : {}),
      ...(b.due !== undefined ? { due: b.due as string } : {}),
      ...(b.kind !== undefined ? { kind: b.kind as string } : {}),
      ...(b.end !== undefined ? { end: b.end as string | null } : {}),
    });
    if (r) reply(200, r);
    else reply(404, { error: 'No pending reminder with that ID.' });
  } else if (req.method === 'POST' && /^\/api\/reminders\/[a-f0-9-]+\/done$/.test(path)) {
    // B-170: the owner marked a delivered reminder done (Coming up); it also counts as read, so no Telegram fallback.
    const done = store.reminderDone ? await store.reminderDone(path.split('/')[3]!) : false;
    reply(done ? 200 : 404, done ? { ok: true } : { error: 'No delivered reminder with that ID.' });
  } else if (req.method === 'DELETE' && /^\/api\/reminders\/[a-f0-9-]+$/.test(path)) {
    reply((await store.cancel(path.split('/').at(-1)!)) ? 200 : 404, { message: 'Cancellation processed.' });
  } else if (req.method === 'GET' && path === '/api/push/key') {
    const key = store.pushPublicKey ? await store.pushPublicKey() : '';
    reply(200, { publicKey: key });
  } else if (req.method === 'GET' && path === '/api/push/status') {
    if (store.pushStatus) {
      reply(200, await store.pushStatus());
    } else if (store.listPushSubscriptions) {
      const subs = await store.listPushSubscriptions();
      reply(200, { subscribed: subs.length > 0, count: subs.length });
    } else {
      reply(200, { subscribed: false, count: 0 });
    }
  } else if (req.method === 'POST' && path === '/api/push/subscribe') {
    const b = await body(req);
    if (
      !b ||
      typeof b.endpoint !== 'string' ||
      !b.keys ||
      typeof b.keys !== 'object' ||
      typeof (b.keys as Record<string, unknown>).p256dh !== 'string' ||
      typeof (b.keys as Record<string, unknown>).auth !== 'string'
    ) {
      throw new Error('endpoint and keys (p256dh, auth) are required.');
    }
    const deviceId = root ? undefined : devices.idOf(bearer);
    if (store.savePushSubscription) {
      await store.savePushSubscription({
        endpoint: b.endpoint,
        p256dh: (b.keys as Record<string, unknown>).p256dh as string,
        auth: (b.keys as Record<string, unknown>).auth as string,
        ...(typeof b.userAgent === 'string' ? { userAgent: b.userAgent } : {}),
        // B-170: a paired device keeps one subscription: its next one replaces this, a revoke removes it.
        ...(deviceId ? { deviceId } : {}),
      });
    }
    reply(201, { ok: true });
  } else if (req.method === 'POST' && path === '/api/push/unsubscribe') {
    const b = await body(req);
    if (!b || typeof b.endpoint !== 'string') {
      throw new Error('endpoint is required.');
    }
    const removed = store.deletePushSubscription ? await store.deletePushSubscription(b.endpoint) : false;
    reply(200, { ok: true, removed });
  } else if (req.method === 'POST' && /^\/api\/inbox\/[A-Za-z0-9_-]{1,64}\/read$/.test(path)) {
    // B-149: the dashboard or workspace showed this item to the owner in a visible page; the Telegram fallback
    // skips a read item. The first read is kept; an unknown item is refused without detail.
    const read = store.inboxRead ? await store.inboxRead(path.split('/')[3]!) : false;
    reply(read ? 200 : 404, read ? { ok: true } : { error: 'Not found.' });
  } else if (req.method === 'POST' && /^\/api\/inbox\/[A-Za-z0-9_-]{1,64}\/answer$/.test(path)) {
    // F-004-T11: the owner's answer to an inbox question, checked against its input surface and stored as data;
    // an action it leads to goes through the approval cards. F-193-T06: one about a plan also resumes or stops that plan.
    // The first answer is kept.
    const b = await body(req);
    if (Object.keys(b).some((k) => k !== 'answer') || !('answer' in b)) throw new Error('answer is required.');
    const result = store.inboxAnswer
      ? await store.inboxAnswer(path.split('/')[3]!, b.answer)
      : ({ ok: false, error: 'not-found', reason: 'Not found.' } as const);
    if (result.ok) reply(200, { answer: result.answer, answered: result.answered });
    else reply({ 'not-found': 404, answered: 409, invalid: 400 }[result.error], { error: result.reason });
  } else if (req.method === 'GET' && path === '/api/inbox') {
    const p = await store.inboxHistory(0, 50);
    if (p.next) throw new Error('History requires /api/inbox/history.');
    reply(200, p.items);
  } else if (req.method === 'GET' && path === '/api/model-usage' && store.modelUsage) {
    const before = url.searchParams.has('before') ? Number(url.searchParams.get('before')) : undefined;
    const limit = url.searchParams.has('limit') ? Number(url.searchParams.get('limit')) : undefined;
    if (
      (before !== undefined && (!Number.isSafeInteger(before) || before < 0)) ||
      (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 20))
    ) {
      reply(400, { error: 'Invalid usage page.' });
      return true;
    }
    reply(200, await store.modelUsage(before, limit));
  } else {
    return false;
  }
  return true;
}
