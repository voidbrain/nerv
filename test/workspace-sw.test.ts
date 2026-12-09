// F-130-T04: a tap on a push the service sends reaches the service through the workspace worker. The real payload
// (src/push.ts) is handed to the real worker file (web/public/workspace-sw.js) in a sandbox: the tap posts the receipt
// to /api/push/opened, and the payload asks Angular's worker (ngsw) to focus or open the workspace.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { formatBriefPushPayload, formatReminderPushPayload } from '../src/push.ts';

function worker() {
  const listeners = new Map<string, (e: unknown) => void>();
  const posts: { url: string; body: unknown }[] = [];
  const self = { addEventListener: (type: string, fn: (e: unknown) => void) => listeners.set(type, fn) };
  runInNewContext(readFileSync('web/public/workspace-sw.js', 'utf8'), {
    self,
    importScripts: (name: string) => assert.equal(name, 'ngsw-worker.js'),
    fetch: async (url: string, init: { body: string }) => {
      posts.push({ url, body: JSON.parse(init.body) });
      return { ok: true };
    },
  });
  const tap = async (data: unknown) => {
    const waits: Promise<unknown>[] = [];
    listeners.get('notificationclick')!({ notification: { data }, waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
  };
  return { tap, posts };
}

test('F-130-T04 join: a tap on a reminder or brief push posts its receipt; the payload opens the workspace', async () => {
  const receipt = 'r'.repeat(24);
  const reminder = formatReminderPushPayload(
    { id: 'rem-1', title: 'Water the basil', due: '2030-01-01T09:00:00Z' },
    receipt,
  );
  const brief = formatBriefPushPayload({ id: 'brief-1', message: 'Good morning\nTwo reminders today' }, receipt);
  for (const payload of [reminder, brief]) {
    const w = worker();
    await w.tap(payload.notification.data);
    assert.deepEqual(w.posts, [{ url: '/api/push/opened', body: { receipt } }]);
    assert.deepEqual(payload.notification.data.onActionClick.default, {
      operation: 'focusLastFocusedOrOpen',
      url: '/',
    });
  }
  // A push without a receipt posts nothing.
  const w = worker();
  await w.tap(formatReminderPushPayload({ id: 'rem-2', title: 'x', due: '2030-01-01T09:00:00Z' }).notification.data);
  assert.deepEqual(w.posts, []);
});
