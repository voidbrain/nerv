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
import { Schedules } from '../src/schedules.ts';
import { ticks } from '../src/watch-rounds.ts';
import { validateWatch } from '../src/watch.ts';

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

function researcher(round: (project: string) => Promise<Note> = async (p) => note(p)) {
  const db = new DatabaseSync(':memory:');
  const schedules = new Schedules(db);
  const settings = { ...RESEARCH_OFF, timeZone: 'UTC' };
  const rounds: [project: string, since: string, seen: string[]][] = [];
  const told: Note[] = [];
  const r = new Researcher(
    db,
    {
      projects: async () => ['alpha', 'beta'],
      round: (p, o) => {
        rounds.push([p, o.since, [...o.seen]]);
        return round(p);
      },
    },
    () => settings,
    async (n) => void told.push(n),
  );
  const context = {
    mainBase: true,
    billing: 'subscription',
    subscriptionShare: null,
    apiDaySpentUsd: 0,
    apiDayUsd: 0,
  } as const;
  return {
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
  };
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
