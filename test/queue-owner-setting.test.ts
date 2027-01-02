// F-268-T03 (owner 2026-12-23 "work has to be done, dont need auth card"): the owner's Save of a queue on the page or the
// phone is its approval, written through the gate and the Ledger in one transaction with the setting. Nothing else can
// make or widen one: no chat, model, MCP call, other base, read-only client or admin token. A real Store and server on a
// throwaway database; invented queues only.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { readConfig } from '../src/config.ts';
import { ForecastSettingsStore } from '../src/forecast-settings-store.ts';
import { DEFAULT_QUEUE_RUNNER, type QueueRun } from '../src/queue-runs.ts';
import { queueTerms, type QueueSetting } from '../src/queue-setting.ts';
import { SETTING_CHANGED } from '../src/rpc.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';

const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
});
const open = () => {
  const store = new Store(':memory:');
  stores.push(store);
  return store;
};
const run = (runner: QueueRun['runner'], extra: Partial<QueueRun> = {}): QueueRun => ({
  runner,
  model: 'default',
  start: 'now',
  ...extra,
});
/** B-604: queues whose Save is pressed on a page that shows them, with `of`, as they are now. */
const pressed = (
  store: Store,
  queues: readonly number[],
  of: { queues?: number; runs?: readonly QueueRun[] } = store.forecastSettings().get(),
) =>
  queues.map((queue) => ({
    queue,
    grant: store.queues().grants.standing(queue)?.id ?? null,
    agent: queueTerms(of, queue, new Date(), DEFAULT_QUEUE_RUNNER, undefined).runner,
  }));
const save = (store: Store, queues: number, runs: QueueRun[], more: Partial<QueueSetting> = {}, by = 'page' as const) =>
  store.saveQueueSetting({ queues, runs, seen: store.forecastSettings().get(), save: [], ...more }, by);
const standing = (store: Store) =>
  store.db
    .prepare(
      "SELECT queue, runner, model, until, steps, base FROM queue_standing WHERE state = 'approved' ORDER BY queue",
    )
    .all()
    .map((r) => ({ ...r }));
const actions = (store: Store) =>
  (
    store.db
      .prepare(
        'SELECT x.tool, x.args, a.decision, a.source FROM actions x LEFT JOIN approvals a ON a.action_id = x.id ORDER BY x.created, x.rowid',
      )
      .all() as { tool: string; args: string; decision: string | null; source: string | null }[]
  ).map((r) => ({ ...r, args: JSON.parse(r.args) as Record<string, unknown> }));
const told = (store: Store) => store.inboxPage(0, 20).items.map((i) => i.message);

describe('F-268-T03 the owner’s Save of a queue is its approval', () => {
  it('is written through the gate, with who, which queue, runner, model, limits and base, and told once', () => {
    const store = open();
    const at = Date.now() + 3_600_000;
    const out = save(store, 2, [run('claude', { until: { at } }), run('codex', { until: { steps: 3 } })]);
    assert.deepEqual(out.approved, [1, 2]);
    assert.equal(store.forecastSettings().get().queues, 2);
    const until = new Date(at).toISOString();
    assert.deepEqual(standing(store), [
      { queue: 1, runner: 'claude', model: 'default', until, steps: null, base: null },
      { queue: 2, runner: 'codex', model: 'default', until: null, steps: 3, base: null },
    ]);
    const rows = actions(store);
    assert.deepEqual(
      rows.map((r) => [r.tool, r.decision, r.source]),
      [
        ['queue.set', 'approve', 'owner-setting:page'],
        ['queue.set', 'approve', 'owner-setting:page'],
      ],
    );
    // The limits that apply to that runner: the day's API credit is no limit of a subscription, dollars none of codex.
    assert.deepEqual(rows[0]!.args, {
      queue: 1,
      runner: 'claude',
      model: 'default',
      until,
      base: null,
      jobUsd: 6, // F-268-T16, changed on purpose: the subscription's own limit
      dayUsd: null,
    });
    assert.deepEqual([rows[1]!.args.jobUsd, rows[1]!.args.dayUsd], [null, null]);
    const [message, ...others] = told(store);
    assert.deepEqual(others, [], 'one message for the Save');
    assert.match(message!, /Q-01: claude/);
    assert.match(message!, /Q-02: codex/);
    assert.match(message!, /no card/);
  });

  it('only the queue that changed is approved', () => {
    const store = open();
    const runs = [1, 2, 3].map((queue) => run('claude', { queue }));
    store.forecastSettings().save({ queues: 3, runs });
    const out = save(store, 3, [runs[0]!, run('codex', { queue: 2 }), runs[2]!]);
    assert.deepEqual(out.approved, [2]);
    assert.deepEqual(
      standing(store).map((s) => s.queue),
      [2],
    );
  });

  it('a queue saved before waits for one Save; a second Save of the same writes and tells nothing', () => {
    const store = open();
    store.forecastSettings().save({ queues: 2, runs: [run('claude'), run('codex')] });
    assert.deepEqual(save(store, 2, [run('claude'), run('codex')]).approved, [], 'no queue was pressed');
    assert.deepEqual(save(store, 2, [run('claude'), run('codex')], { save: pressed(store, [1, 2]) }).approved, [1, 2]);
    assert.deepEqual(save(store, 2, [run('claude'), run('codex')], { save: pressed(store, [1, 2]) }).approved, []);
    assert.equal(actions(store).length, 2);
    assert.equal(told(store).length, 1);
  });

  // Review of #2530: each of these saved the setting and left the earlier permission, which had no end, alive.
  for (const [name, queues, next] of [
    ['whose end has passed', 1, run('claude', { until: { at: Date.now() - 60_000 } })],
    ['on an agent that asks with its own cards', 1, run('opencode-local')],
    ['that turns the queue off', 0, run('claude')],
  ] as const)
    it(`a Save ${name} ends the earlier permission at once`, () => {
      const store = open();
      const more = queues ? [] : [run('codex')];
      save(store, 1 + more.length, [...more, run('claude')]);
      assert.equal(standing(store).length, 1 + more.length);
      const out = save(store, 1, queues ? [next] : [run('codex')]);
      assert.deepEqual(out.approved, []);
      assert.deepEqual(
        standing(store).map((s) => s.runner),
        queues ? [] : ['codex'],
      );
    });

  it('an API-credit queue names its real limits; a dollar cap that goes is said and written', () => {
    const store = open();
    const sdk = (capUsd?: number) => run('claude-sdk', capUsd ? { capUsd, capSince: 1 } : {});
    save(store, 1, [sdk(20)]);
    assert.deepEqual(
      [actions(store)[0]!.args.jobUsd, actions(store)[0]!.args.dayUsd, actions(store)[0]!.args.capUsd],
      [1, 5, 20],
    );
    assert.match(told(store)[0]!, /at most \$5\.00 a day on the API credit/);
    assert.match(told(store)[0]!, /at most \$20\.00 for this queue/);
    assert.deepEqual(save(store, 1, [sdk()]).approved, [1]);
    assert.equal(actions(store).length, 2);
    assert.equal(actions(store)[1]!.args.capUsd, null);
    assert.ok(told(store).some((m) => /no longer a cap of its own/.test(m)));
    assert.deepEqual(
      save(store, 1, [sdk()], { save: pressed(store, [1]) }).approved,
      [],
      'nothing changed: nothing is said again',
    );
  });

  it('an old page saves nothing: the queues changed since it read them', () => {
    const store = open();
    const seen = store.forecastSettings().get();
    save(store, 1, [run('codex')]);
    assert.throws(() => save(store, 1, [run('claude')], { seen }), /changed/);
    assert.equal(store.forecastSettings().get().runs![0]!.runner, 'codex');
    assert.equal(standing(store)[0]!.runner, 'codex');
  });

  it('a Save that fails half way changes neither the setting nor an approval', () => {
    const store = open();
    const before = store.forecastSettings().get();
    const decide = store.decide.bind(store);
    let n = 0;
    store.decide = ((...a: Parameters<typeof decide>) => {
      if (++n === 2) throw new Error('disk full');
      return decide(...a);
    }) as typeof store.decide;
    assert.throws(() => save(store, 2, [run('claude'), run('codex')]), /disk full/);
    store.decide = decide;
    assert.deepEqual(store.forecastSettings().get(), before);
    assert.deepEqual(standing(store), []);
    assert.deepEqual(actions(store), []);
    assert.deepEqual(told(store), []);
  });

  it('keeps the other settings, and approves no queue that is off, past its end or unsandboxed', () => {
    const store = open();
    store.forecastSettings().save({ hoursPerDay: 6 });
    const past = { at: Date.now() - 1000 };
    const out = save(store, 2, [run('opencode-local'), run('claude', { until: past })], {
      save: pressed(store, [1, 2, 3], { queues: 2, runs: [run('opencode-local'), run('claude', { until: past })] }),
    });
    assert.deepEqual(out.approved, []);
    assert.equal(store.forecastSettings().get().hoursPerDay, 6);
    assert.deepEqual(standing(store), []);
  });

  it('a settings row changed with no Save approves nothing, and a database copied to another base neither', () => {
    const store = open();
    store.forecastSettings().save({ queues: 1, runs: [run('claude')] });
    assert.deepEqual(standing(store), []);
    save(store, 1, [run('claude')], { save: pressed(store, [1]) });
    const grants = store.queues().grants;
    assert.equal(grants.standingLive(grants.standing(1)), true);
    store.db.prepare("UPDATE queue_standing SET base = 'another-base'").run();
    assert.equal(grants.standingLive(grants.standing(1)), false);
  });
});

// B-604-T02 (review of #2609): the default agent for queues is config.json's, not the settings', so it can change after
// the line is drawn: a line that showed codex, and no money, approved paid work.
describe('B-604-T02 a press approves the agent its line showed', () => {
  it('the default agent changed since: nothing is saved, and the line read again approves the paid one', () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-save-agent-'));
    const store = new Store(':memory:', undefined, { home });
    try {
      const agent = (runner: QueueRun['runner']) =>
        writeFileSync(
          join(home, 'config.json'),
          JSON.stringify({ ...readConfig(home), queueRunner: { runner, model: 'default' } }),
        );
      const press = (drawn: QueueRun['runner']) =>
        save(store, 2, [run('codex', { queue: 1 })], {
          save: [
            { queue: 1, grant: null, agent: 'codex' },
            { queue: 2, grant: null, agent: drawn },
          ],
        }).approved;
      agent('codex');
      store.forecastSettings().save({ queues: 2, runs: [run('codex', { queue: 1 })] });
      agent('claude-sdk');
      assert.throws(() => press('codex'), { code: SETTING_CHANGED });
      assert.deepEqual(standing(store), [], 'neither queue of the press');
      assert.deepEqual(press('claude-sdk'), [1, 2]);
      assert.equal(standing(store).find((s) => s.queue === 2)!.runner, 'claude-sdk');
    } finally {
      store.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
});

// B-604-T03 (review of B-604-T02): the number of queues is a field beside the forecast that names no agent and says nothing
// of an approval, yet a higher number approved the added queue on the default agent of that moment, the paid one too.
describe('B-604-T03 a higher number of queues approves none', () => {
  for (const runner of ['claude-sdk', 'claude'] as const)
    it(`the added queue on the default agent ${runner} waits for its own Save`, () => {
      const home = mkdtempSync(join(tmpdir(), 'nerv-more-queues-'));
      const store = new Store(':memory:', undefined, { home });
      try {
        writeFileSync(
          join(home, 'config.json'),
          JSON.stringify({ ...readConfig(home), queueRunner: { runner, model: 'default' } }),
        );
        const first = [run('codex', { queue: 1 })];
        save(store, 1, first);
        const [kept] = standing(store);
        assert.deepEqual(save(store, 2, first).approved, []);
        assert.equal(store.forecastSettings().get().queues, 2, 'the number is saved');
        assert.deepEqual(standing(store), [kept], 'the queue that had its approval keeps it');
        assert.equal(told(store).length, 1, 'nothing was approved, so nothing is told');
        // Lowered and raised again: the approval it had before is no approval now.
        const press = [{ queue: 2, grant: null, agent: runner }];
        assert.deepEqual(save(store, 2, first, { save: press }).approved, [2]);
        save(store, 1, first);
        assert.deepEqual(save(store, 2, first).approved, []);
        assert.deepEqual(standing(store), [kept]);
      } finally {
        store.close();
        rmSync(home, { recursive: true, force: true });
      }
    });

  it('a queue added with the agent the owner chose for it is approved by that Save', () => {
    const store = open();
    save(store, 1, [run('codex', { queue: 1 })]);
    const out = save(store, 2, [run('codex', { queue: 1 }), run('claude', { queue: 2 })]);
    assert.deepEqual(out.approved, [2]);
  });

  it('a queue that loses its own agent loses its approval: the default was not chosen for it', () => {
    const store = open();
    save(store, 1, [run('claude', { queue: 1, until: { steps: 3 } })]);
    assert.deepEqual(save(store, 1, []).approved, []);
    assert.deepEqual(standing(store), []);
  });
});

describe('F-268-T03 nothing else can set a queue', () => {
  const args = { queue: 1, runner: 'claude', model: 'default', base: null, jobUsd: 3, dayUsd: 5 };

  it('an action proposed by chat, a model or an MCP call is refused before the gate, whatever its spelling', () => {
    const store = open();
    store.forecastSettings().save({ queues: 1, runs: [run('claude')] });
    for (const trust of ['trusted', 'tainted'] as const)
      for (const action of [
        { tool: 'queue.set', args },
        { tool: ' Queue.Set ', args },
        { tool: 'kaji.run', args: { base: 'NERV-02', tool: 'queue.set', args } },
      ]) {
        const sortie = store.ledger.openSortie('misato', 'an invented request', trust);
        assert.throws(() => store.runAction(sortie, { ...action, stage: 'production' }), /page or the phone|no tool/);
      }
    assert.deepEqual(actions(store), []);
    assert.deepEqual(standing(store), []);
  });

  it('a card that names it, made around the gate, is approved by no tap, peer, CLI or API', () => {
    const store = open();
    store.forecastSettings().save({ queues: 1, runs: [run('claude')] });
    const sortie = store.ledger.openSortie('owner', 'an invented request', 'trusted');
    const { approvalId } = store.ledger.propose(sortie, { tool: 'queue.set', args, stage: 'production' });
    for (const source of ['telegram', 'peer:NERV-01', 'api', 'cli', 'grant:invented'])
      assert.throws(() => store.decide(approvalId!, 'approve', source), /page or the phone/);
    assert.deepEqual(standing(store), []);
  });

  it('the admin token is refused; a page session saves; the body cannot name its own source', async () => {
    const store = open();
    const token = 'q'.repeat(32);
    const calls: boolean[] = [];
    Object.assign(store, { queuesSaved: async (changed: boolean) => void calls.push(changed) });
    const login: string[] = [];
    const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const send = async (method: string, path: string, bearer: string, body?: unknown) => {
      const r = await fetch(origin + path, {
        method,
        headers: { authorization: 'Bearer ' + bearer, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: r.status, json: (await r.json()) as Record<string, unknown> };
    };
    const path = '/api/live-index/queue-setting';
    const setting = { queues: 1, runs: [run('claude')], seen: {}, save: [{ queue: 1, grant: null, agent: 'claude' }] };
    try {
      const refused = await send('PUT', path, token, setting);
      assert.equal(refused.status, 403);
      assert.match(String(refused.json.error), /page or the phone/);
      assert.equal((await send('PUT', path, 'not-a-session', setting)).status, 401);
      // The old whole-page save, with the token or a session, changes no queue: an old page approves nothing.
      const old = await send('PUT', '/api/live-index/forecast-settings', token, {
        hoursPerDay: 6,
        ...setting,
        seen: undefined,
        save: undefined,
      });
      assert.deepEqual(old.json, { hoursPerDay: 6 });
      assert.deepEqual(standing(store), []);

      const { json } = await send('POST', '/api/session/codes', token, {});
      login.push(String(json.code));
      const session = String((await send('POST', '/api/session/exchange', '', { code: login[0] })).json.token);
      assert.equal((await send('PUT', path, session, { ...setting, by: 'phone' })).status, 400);
      // B-604: a page from before the change names no grant; it saves nothing.
      assert.equal((await send('PUT', path, session, { ...setting, save: [1] })).status, 400);
      // B-604-T02: nor does one that names no agent.
      assert.equal((await send('PUT', path, session, { ...setting, save: [{ queue: 1, grant: null }] })).status, 400);
      const saved = await send('PUT', path, session, { ...setting, seen: { hoursPerDay: 6 } });
      assert.equal(saved.status, 200);
      assert.deepEqual(saved.json, { hoursPerDay: 6, queues: 1, runs: [run('claude', { queue: 1 })] });
      assert.equal(standing(store).length, 1);
      assert.equal(actions(store)[0]!.source, 'owner-setting:page');
      assert.deepEqual(calls, [false, true], 'the whole-page save is no queue save; the Save goes on at once');
      const stale = await send('PUT', path, session, { ...setting, runs: [run('codex')] });
      assert.equal(stale.status, 409);
      assert.equal(standing(store)[0]!.runner, 'claude');
    } finally {
      await new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
    }
  });
});

it('F-268-T03: the whole-page save keeps the queues the service has', () => {
  const store = open();
  const settings = new ForecastSettingsStore(store.db);
  settings.save({ queues: 2, runs: [run('codex')] });
  assert.deepEqual(settings.saveOthers({ queues: 5, runs: [], hoursPerDay: 4 }), {
    queues: 2,
    runs: [run('codex', { queue: 2 })],
    hoursPerDay: 4,
  });
  assert.throws(() => settings.saveOthers({ hoursPerDay: -1 }));
});
