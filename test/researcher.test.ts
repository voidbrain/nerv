// When the researcher works and how it is seen that it does (F-256-T16): off by default, one project a day, its limit,
// and late or failed with since when, never in order. A stand-in round; neutral invented projects.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ROLES } from '../src/keeper-duties.ts';
import { roleState, readRoleTimes } from '../src/role-times.ts';
import { roleLine, roleStalls } from '../src/role-stalls.ts';
import type { Note } from '../src/research-round.ts';
import { noteText, RESEARCH_OFF, Researcher, ResearchStore } from '../src/researcher.ts';
import { OWN_SCHEDULE } from '../src/research-state.ts';
import { Schedules } from '../src/schedules.ts';
import { ticks } from '../src/watch-rounds.ts';
import { validateWatch } from '../src/watch.ts';
import { anotherProcess } from './fixtures/another-process.ts';

const ROLE = ROLES.find((r) => r.id === 'researcher')!;
const DAY = 86_400_000;
const START = new Date('2026-12-30T12:00:00Z');
const FACTS = { projects: [], commit: () => true };
const after = (days: number) => new Date(START.getTime() + days * DAY);
const note = (project: string, more: Partial<Note> = {}): Note => ({
  project,
  day: '2026-12-31',
  finds: [
    {
      key: 'maps/free',
      outcome: 'step',
      title: 'Plan a day by walking time',
      learn: 'It orders places by distance',
      part: 'The day page',
      cost: '2 h',
      against: 'Needs a routing service',
      source: 'https://github.com/maps/free',
      date: '2026-12-20',
      licence: 'GPL-3.0',
      mayCopy: false,
    },
  ],
  known: 1,
  looked: ['maps/free'],
  tokens: 3_000,
  ...more,
});

type Round = (project: string, signal?: AbortSignal, used?: (tokens: number | null) => void) => Promise<Note>;
function researcher(round: Round = async (p) => note(p), db = new DatabaseSync(':memory:')) {
  const schedules = new Schedules(db);
  const settings = { ...RESEARCH_OFF, timeZone: 'UTC' };
  const rounds: [project: string, since: string, seen: string[]][] = [];
  const told: Note[] = [];
  const world = { broken: '' };
  const r = new Researcher(
    db,
    {
      projects: async () => {
        if (world.broken === 'projects') throw new Error('the live index does not name the projects');
        return ['alpha', 'beta'];
      },
      round: (p, o) => {
        rounds.push([p, o.since, [...o.seen]]);
        return round(p, o.signal, o.used);
      },
    },
    () => {
      if (world.broken === 'settings') throw new Error('invented: a comma too many');
      return settings;
    },
    async (n) => {
      if (world.broken === 'tell') throw new Error('no inbox');
      told.push(n);
    },
    5,
  );
  const context = {
    mainBase: true,
    billing: 'subscription',
    subscriptionShare: null,
    apiDaySpentUsd: 0,
    apiDayUsd: 0,
  } as const;
  return Object.assign(world, {
    db,
    settings,
    rounds,
    told,
    async day(now: Date) {
      schedules.tick(now, context);
      await r.tick(now);
    },
    state(now: Date) {
      const last = readRoleTimes(db, { now, ...FACTS }).roles['researcher']!;
      return { shown: last.result, state: roleState(ROLE, last, now), since: last.since, why: last.why };
    },
  });
}

test('it is off until the owner turns it on, and off is said', async () => {
  const r = researcher();
  assert.equal(RESEARCH_OFF.on, false);
  for (let d = 0; d < 3; d++) await r.day(after(d));
  assert.deepEqual(r.rounds, []);
  assert.equal(r.state(after(3)).state, 'off');
  const never = readRoleTimes(new DatabaseSync(':memory:'), { now: START, ...FACTS }).roles['researcher'];
  assert.equal(roleState(ROLE, never, START), 'off');
});

test('on, it does one project a day, each again only after the rhythm, and knows what it looked at', async () => {
  const r = researcher();
  r.settings.on = true;
  await r.day(START);
  assert.deepEqual(r.rounds, [], 'its hour has not come');
  for (let d = 1; d <= 29; d++) await r.day(after(d));
  assert.deepEqual(r.rounds, [
    ['alpha', '2026-12-01', []],
    ['beta', '2026-12-02', ['maps/free']],
  ]);
  await r.day(after(32));
  assert.deepEqual(r.rounds[2], ['alpha', '2026-12-31', ['maps/free', 'maps/free'].slice(0, 1)]);
  assert.equal(r.told.length, 3);
  assert.equal(r.state(after(32)).state, 'part', 'it works, and a part is still to build');
  const last = readRoleTimes(r.db, { now: after(32), ...FACTS }).roles['researcher'];
  assert.equal(roleState({ ...ROLE, step: undefined }, last, after(32)), 'filled');
  r.settings.on = false;
  await r.day(after(40));
  assert.equal(r.rounds.length, 3);
  assert.equal(r.state(after(40)).shown, 'off');
});

test('a failed round is shown with its reason and since when, holds up nobody, and ends with one that goes well', async () => {
  let broken = true;
  const r = researcher(async (p) => (broken ? Promise.reject(new Error('GitHub did not answer')) : note(p)));
  r.settings.on = true;
  await r.day(START);
  for (const d of [1, 2, 3]) await r.day(after(d));
  assert.deepEqual(
    r.rounds.map(([p]) => p),
    ['alpha', 'beta', 'alpha'],
  );
  const { state, ...failed } = r.state(after(3));
  assert.deepEqual(failed, { shown: 'failed', since: after(1).toISOString(), why: 'GitHub did not answer' });
  assert.notEqual(state, 'filled');
  broken = false;
  await r.day(after(4));
  assert.equal(r.state(after(4)).shown, 'done');
});

test('what fails before or after the round leaves its reason too', async () => {
  const r = researcher();
  r.settings.on = true;
  r.broken = 'projects';
  await r.day(START);
  await r.day(after(1));
  assert.equal(r.state(after(1)).why, 'the live index does not name the projects');
  assert.equal(r.state(after(1)).shown, 'failed');
  const s = researcher();
  s.settings.on = true;
  s.broken = 'tell';
  await s.day(START);
  await s.day(after(1));
  assert.deepEqual([s.state(after(1)).shown, s.state(after(1)).why], ['failed', 'no inbox']);
});

test('the pause of the owner holds; the switch undoes only its own', async () => {
  const r = researcher();
  r.settings.on = true;
  await r.day(START);
  const schedules = new Schedules(r.db);
  const state = () => schedules.list().find((s) => s.id === OWN_SCHEDULE)?.state;
  schedules.pause(OWN_SCHEDULE);
  await r.day(new Date(START.getTime() + 300_000));
  assert.equal(state(), 'paused');
  r.settings.on = false;
  await r.day(after(1));
  r.settings.on = true;
  await r.day(after(2));
  assert.equal(state(), 'paused', 'his pause outlives the switch');
  assert.equal(r.state(after(2)).state, 'off');
  assert.deepEqual(r.rounds, []);
  schedules.resume(OWN_SCHEDULE, after(2));
  r.settings.on = false;
  await r.day(after(2));
  assert.equal(state(), 'paused');
  r.settings.on = true;
  await r.day(after(2));
  assert.equal(state(), 'on');
});

for (const how of ['switch', 'pause'] as const)
  test(
    `the ${how} ends a round at work: no message, no note, and the question is stopped`,
    { timeout: 5_000 },
    async () => {
      let stopped = false;
      const r = researcher(
        (_p, signal) =>
          new Promise((_, reject) => {
            if (how === 'switch') r.settings.on = false;
            else new Schedules(r.db).pause(OWN_SCHEDULE);
            signal?.addEventListener('abort', () => {
              stopped = true;
              reject(new Error('stopped'));
            });
          }),
      );
      r.settings.on = true;
      await r.day(START);
      await r.day(after(1));
      assert.ok(stopped);
      assert.deepEqual(r.told, []);
      assert.deepEqual(new ResearchStore(r.db).notes(), []);
      assert.equal(new Schedules(r.db).runs()[0]!.state, 'interrupted');
      assert.equal(r.state(after(1)).shown, 'off');
    },
  );

test('a round that ends well after it was switched off is not told', async () => {
  const r = researcher(async (p) => ((r.settings.on = false), note(p)));
  r.settings.on = true;
  await r.day(START);
  await r.day(after(1));
  assert.deepEqual([r.told.length, new Schedules(r.db).runs()[0]!.state], [0, 'interrupted']);
});

test('a round that could not open some pages is not done: the note says how many', async () => {
  const r = researcher(async (p) => note(p, { refused: 2 }));
  r.settings.on = true;
  await r.day(START);
  await r.day(after(1));
  assert.equal(r.state(after(1)).shown, 'partly');
  assert.match(noteText(note('alpha', { refused: 2 }), 'en'), /2 pages could not be read/);
  assert.match(noteText(note('alpha', { refused: 2 }), 'it'), /2 pagine non si sono potute leggere/);
});

test('one that used more than the limit is a failure, and what it found is kept', async () => {
  const r = researcher(async (p) => note(p, { tokens: 15_001 }));
  r.settings.on = true;
  await r.day(START);
  await r.day(after(1));
  assert.match(String(r.state(after(1)).why), /15001 tokens of 15000/);
  assert.equal(new ResearchStore(r.db).notes().length, 1);
});

test('a day nobody woke it is late, with the last time it worked', async () => {
  const r = researcher();
  r.settings.on = true;
  await r.day(START);
  await r.day(after(1));
  assert.equal(r.state(after(2)).shown, 'done');
  assert.deepEqual([r.state(after(4)).shown, r.state(after(4)).since], ['late', after(2.5).toISOString()]);
});

test('a round whose message fails is not done and paid twice', async () => {
  const r = researcher();
  r.settings.on = true;
  await r.day(START);
  r.told.push = () => {
    throw new Error('no inbox');
  };
  await r.day(after(1));
  await r.day(after(1));
  assert.equal(r.rounds.length, 1);
  assert.equal(r.state(after(1)).shown, 'failed');
});

test('two watches in one round: one that fails stops neither, and is said', async () => {
  let ended = false;
  const slow = { tick: async () => void (await new Promise((done) => setTimeout(done, 20)), (ended = true)) };
  await assert.rejects(ticks([{ tick: async () => Promise.reject(new Error('one')) }, slow]), /one/);
  assert.ok(ended);
});

test('its settings are checked: on or off, tokens for a round, days for a project', () => {
  const read = (research: unknown) => validateWatch({ triggers: [], research }).research;
  assert.deepEqual(read({ on: true }), { on: true, tokensPerRound: 15_000, everyDays: 30 });
  assert.deepEqual(read({ on: false, tokensPerRound: 6_000, everyDays: 7 }), {
    on: false,
    tokensPerRound: 6_000,
    everyDays: 7,
  });
  assert.equal(validateWatch({ triggers: [] }).research, undefined);
  for (const bad of [
    null,
    {},
    { on: 'yes' },
    { on: true, tokensPerRound: 1e6 },
    { on: true, everyDays: 1 },
    { on: true, more: 1 },
  ])
    assert.throws(() => read(bad), /watch\.research/);
});

test('nobody can add a second schedule for it', () => {
  const add = () =>
    new Schedules(new DatabaseSync(':memory:')).add({
      name: 'x',
      job: { kind: 'check', check: 'researcher' },
      when: { daily: { time: '08:00' } },
      timeZone: 'UTC',
    });
  assert.throws(add, /already/);
});

test('the note says outcome, source, day and licence, in English and Italian', () => {
  const en = noteText(note('alpha'), 'en');
  for (const part of ['alpha', 'Worth a step', 'https://github.com/maps/free', '20 Dec', 'GPL-3.0: ideas only'])
    assert.ok(en.includes(part), `${part} in ${en}`);
  const it = noteText(note('alpha'), 'it');
  for (const part of ['Vale un passo', '20 dic', 'GPL-3.0: solo idee'])
    assert.ok(it.includes(part), `${part} in ${it}`);
  assert.doesNotMatch(en + it, /[A-Z]-\d{3}/);
});

test('a day counts by the note it left: a start and an end alone are not proven, one with no end is stuck', async () => {
  const r = researcher();
  r.settings.on = true;
  await r.day(START);
  await r.day(after(1));
  assert.equal(r.state(after(1)).shown, 'done');
  // Both projects have their note, and none is due: a day without a round is in order.
  await r.day(after(2));
  await r.day(after(3));
  assert.equal(r.rounds.length, 2);
  assert.equal(r.state(after(3)).shown, 'done');
  // Its run says done, and the note is not there.
  r.db.exec('DELETE FROM research_rounds');
  assert.equal(r.state(after(3)).shown, 'unproven');
  // A round in which GitHub showed nothing at all proves nothing.
  const empty = researcher(async (p) => note(p, { finds: [], looked: [], known: 0, tokens: 0 }));
  empty.settings.on = true;
  await empty.day(START);
  await empty.day(after(1));
  assert.equal(empty.state(after(1)).shown, 'unproven');
  // A project that was due and got no round.
  await r.day(after(4));
  r.db.exec("UPDATE schedule_runs SET state='done'");
  r.db.prepare('UPDATE research_rounds SET at=?').run(after(-40).toISOString());
  assert.equal(r.state(after(4)).shown, 'unproven');
  // It hangs.
  r.db.exec("UPDATE schedule_runs SET state='pending' WHERE created=(SELECT max(created) FROM schedule_runs)");
  assert.equal(r.state(new Date(after(4).getTime() + 2 * 3_600_000)).shown, 'stuck');
});

test('the owner is told when it is late, stuck, not proven or failed, and not when he switched it off', async () => {
  const r = researcher(async () => Promise.reject(new Error('GitHub did not answer')));
  const told = (now: Date) =>
    roleStalls({ roles: { researcher: readRoleTimes(r.db, { now, ...FACTS }).roles['researcher']! }, duties: {} });
  await r.day(START);
  assert.deepEqual(told(START), []);
  r.settings.on = true;
  await r.day(START);
  await r.day(after(1));
  const [stall] = told(after(1));
  assert.deepEqual(
    [stall?.what, stall?.since],
    [['researcher', 'failed', 'GitHub did not answer'], after(1).toISOString()],
  );
  assert.equal(
    roleLine(stall!.what, '31 Dec', 'en'),
    'Researcher: its last run failed, since 31 Dec: GitHub did not answer.',
  );
  assert.equal(
    roleLine(stall!.what, '31 dic', 'it'),
    'Ricercatore: l’ultimo giro non è riuscito, da 31 dic: GitHub non ha risposto.',
  );
  assert.deepEqual(told(after(4))[0]?.what, ['researcher', 'late']);
});

for (const when of ['at work', 'at its end'] as const)
  test(
    `settings that cannot be read ${when} of a round end it with its reason; NERV goes on, and it is not run again`,
    { timeout: 5_000 },
    async () => {
      const r = researcher(async (p) => {
        r.broken = 'settings';
        return when === 'at work' ? new Promise<Note>(() => undefined) : note(p);
      });
      r.settings.on = true;
      await r.day(START);
      await r.day(after(1));
      assert.equal(r.rounds.length, 1);
      assert.deepEqual(r.told, [], 'cannot tell is may not');
      assert.deepEqual(
        new Schedules(r.db).runs().filter((x) => x.state === 'pending'),
        [],
      );
      r.broken = '';
      assert.equal(r.state(after(1)).shown, 'failed');
      assert.match(String(r.state(after(1)).why), /could not be read.*invented: a comma too many/);
      await r.day(after(1)); // NERV started again
      assert.equal(r.rounds.length, 1);
    },
  );

test('one that never ran is not known: the word is not "done"', async () => {
  const r = researcher();
  r.settings.on = true;
  await r.day(START);
  const last = readRoleTimes(r.db, { now: START, ...FACTS }).roles['researcher']!;
  assert.deepEqual([last.at, last.result], [null, null]);
  assert.equal(roleState({ ...ROLE, step: undefined }, last, START), 'unknown');
});

for (const [how, asked, want] of [
  ['before it asked the model', undefined, /nothing was used/],
  ['while the model answered', null, /what it used is not known/],
  ['after the answer', 4_200, /4200 tokens were used/],
] as const)
  test(`a round stopped ${how} leaves what it used`, { timeout: 5_000 }, async () => {
    const r = researcher((_p, _signal, used) => {
      if (asked !== undefined) used!(asked);
      r.settings.on = false;
      return new Promise(() => undefined);
    });
    r.settings.on = true;
    await r.day(START);
    await r.day(after(1));
    const rows = r.db.prepare('SELECT project,note,failed FROM research_rounds').all() as Record<string, string>[];
    assert.deepEqual([rows.length, rows[0]?.project, rows[0]?.note], [1, 'alpha', null]);
    assert.match(rows[0]!.failed!, /switched off/);
    assert.match(rows[0]!.failed!, want);
    assert.equal(r.state(after(1)).shown, 'off');
  });

test('a round that NERV’s stop cut off is not paid again: it has failed, and the next day is a new one', async (t) => {
  const first = researcher(() => new Promise(() => {}));
  t.after(() => void (first.settings.on = false)); // its round ends
  first.settings.on = true;
  await first.day(START);
  void first.day(after(1));
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(first.rounds.length, 1);
  anotherProcess(first.db);
  const again = researcher(undefined, first.db);
  again.settings.on = true;
  const soon = new Date(after(1).getTime() + 60_000);
  await again.day(soon);
  assert.equal(again.rounds.length, 0);
  const { shown, why } = again.state(soon);
  assert.deepEqual([shown, why], ['failed', 'NERV stopped while it worked']);
  await again.day(after(2));
  assert.equal(again.rounds.length, 1);
});
