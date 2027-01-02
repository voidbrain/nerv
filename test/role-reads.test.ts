// F-256-T15: no role says that it did its work when it could not read. For each role of the table, each of its reads is
// refused in turn, round after round, once it had done its work well: it never says "done" or "found", and once its
// time has passed the stall watch names it. A role that is not here fails. Invented data and a fake clock.
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/store.ts';
import { looksAt, ROLES, type FindingKind } from '../src/keeper-duties.ts';
import { Estimator } from '../src/estimator.ts';
import { KeeperStore, type ProjectReadings } from '../src/keeper.ts';
import { keeperReaders } from '../src/keeper-readers.ts';
import { KeeperWatch } from '../src/keeper-watch.ts';
import { MachineKeeper, type MachineSources } from '../src/machine-keeper.ts';
import type { Drill } from '../src/restore-drill.ts';
import { plannerOf } from '../src/planner-round.ts';
import { researchRunner } from '../src/research-runner.ts';
import { Researcher, RESEARCH_OFF } from '../src/researcher.ts';
import { readRoleTimes, type RoleTimes } from '../src/role-times.ts';
import { roleStalls } from '../src/role-stalls.ts';
import { Schedules } from '../src/schedules.ts';
import { defaultAutoUpdatePolicy } from '../src/update-policy.ts';
import { Updater, type Unit, type UpdaterSources } from '../src/updater-role.ts';
import { closing, pull, sha, world as landing } from './fixtures/landing-world.ts';
import { rulesClones } from './fixtures/rules-clones.ts';
import { job, sha as commit, T0, world as reviews } from './fixtures/review-world.ts';

const HOUR = 3_600_000;
const MINUTE = 60_000;
const START = Date.parse('2030-03-10T00:10:00Z');

/** What the table says of the roles at the end of rounds in which `read` was refused; null: none was. */
interface Round {
  read: string | null;
  times: RoleTimes;
  /** The roles whose work that read is; absent: the one role the rounds are of. */
  of?: string[];
  /** The part told the owner itself. */
  told?: boolean;
}
type Rounds = () => Promise<Round[]>;

/** Runs the rounds with nothing refused, then once for each read that was seen in them. */
async function eachRefused(rounds: (refused: string | null, seen: Set<string>) => Promise<Omit<Round, 'read'>>) {
  const seen = new Set<string>();
  const all: Round[] = [{ read: null, ...(await rounds(null, seen)) }];
  for (const read of [...seen]) all.push({ read, ...(await rounds(read, new Set())) });
  return all;
}
/** A call to GitHub without what changes from one to the next. */
const shape = (call: string) => call.replace(/[0-9a-f]{40}/g, 'SHA').replace(/\d+/g, 'N');
/** The sources with one of them refused; `seen` gets the name of each that is asked. */
const refusing = <T extends object>(sources: T, is: (name: string) => boolean, seen: Set<string>, of = ''): T =>
  new Proxy(sources, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]): unknown => {
        const name = of + String(key);
        seen.add(name);
        if (is(name)) throw new Error('invented: no answer');
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });

/** The looks at the projects: every kind of reading refused, then main, then the whole look. */
const keepers: Rounds = async () => {
  const projects = ['nerv', 'bricks'];
  const of = (kind: FindingKind) => [
    'project-keeper',
    ...ROLES.flatMap(({ id, seen }) => {
      if (!seen) return [];
      const { evidence } = seen;
      return ('duty' in evidence && evidence.duty === kind) || ('check' in evidence && kind === 'main-ci') ? [id] : [];
    }),
  ];
  const all = ROLES.flatMap((r) => (r.seen && READS[r.id] === keepers ? [r.id] : []));
  const run = async (refused: string | null): Promise<RoleTimes> => {
    const store = new Store(':memory:');
    let now = START;
    let refuse: string | null = null;
    try {
      const watch = new KeeperWatch(
        store.db,
        {
          projects: async () => ({ projects, complete: true }),
          main: async () => (refuse === 'main' ? null : sha(1)),
          look: async (project, { night }) => {
            if (refuse === 'look') throw new Error('invented');
            const kinds = looksAt(project).filter((d) => d.look === 'hourly' || night);
            return Object.fromEntries(
              kinds.map((d) => [d.id, d.id === refuse ? { unread: 'No answer.' } : { found: [] }]),
            ) as ProjectReadings;
          },
        },
        () => 'UTC',
      );
      // Two and a half days: one of the readings is made at night only.
      for (let i = 0; i < 2 * 60; i++, now += 30 * MINUTE) {
        if (i === 2 * 6) refuse = refused;
        store.watchPoll(new Date(now));
        await watch.tick(new Date(now));
      }
      return readRoleTimes(store.db, { now: new Date(now - 20 * MINUTE), projects, commit: () => true });
    } finally {
      store.close();
    }
  };
  const kinds = [...new Set(projects.flatMap((p) => looksAt(p).map((d) => d.id)))];
  const rounds: Round[] = [{ read: null, times: await run(null), of: all }];
  for (const kind of kinds) rounds.push({ read: kind, times: await run(kind), of: of(kind) });
  for (const read of ['main', 'look']) rounds.push({ read, times: await run(read), of: all });
  return rounds;
};

const reviewer: Rounds = () =>
  eachRefused(async (refused, seen) => {
    const w = reviews([job(1)]);
    w.steps['alpha:F-050-T01'] = { status: 'planned', dependsOn: [], effort: {} };
    await w.look();
    w.prs.push(job(2, { head: commit('b'), branch: 'coding/f-050-t01-d5fbc99d' }));
    w.state.refuse = (call) => {
      // `gh` with the name of a branch or a commit in it is the same read.
      const read = shape(call);
      seen.add(read);
      return read === refused;
    };
    for (let i = 0; i < 30; i++) {
      w.state.now += 5 * MINUTE;
      await w.look();
    }
    const now = new Date(w.state.now);
    return {
      times: readRoleTimes(w.db, { now, projects: ['alpha'], commit: () => true }),
      told: w.notices.length > 0,
    };
  });

const lander: Rounds = () =>
  eachRefused(async (refused, seen) => {
    mock.timers.enable({ apis: ['Date'], now: T0 });
    try {
      const w = landing([pull(1)]);
      w.read(1, 'APPROVE');
      await w.round([1]);
      w.now.main.add(sha(901));
      await w.round();
      w.pulls.push(pull(2, { branch: 'coding/f-050-t01-d5fbc99d' }), closing(3));
      w.read(2, 'APPROVE');
      w.now.main.add(sha(902)).add(sha(903));
      w.now.refuse = (call) => {
        seen.add(shape(call));
        return shape(call) === refused;
      };
      for (let i = 0; i < 15; i++) {
        mock.timers.setTime(T0 + (i + 1) * 10 * MINUTE);
        await w.round([2, 3]).catch(() => undefined); // it is written as the round's end
      }
      return { times: readRoleTimes(w.db, { now: new Date(), projects: ['alpha'], commit: () => true }) };
    } finally {
      mock.timers.reset();
    }
  });

const updater: Rounds = () =>
  eachRefused(async (refused, seen) => {
    const store = new Store(':memory:');
    let now = START;
    let refuse: string | null = null;
    const is = (name: string) => name === refuse;
    try {
      const unit: Unit = {
        id: 'oven',
        name: 'Oven',
        target: 'service:oven',
        running: async () => sha(1),
        newest: async () => ({ commit: sha(2), since: new Date(now - HOUR).toISOString() }),
        hold: async () => null,
      };
      const sources: UpdaterSources = {
        units: async () => [refusing(unit, is, seen, 'unit ')],
        now: async () => ({ steps: { alpha: 1 }, moving: 0, idle: 0 }),
        look: async () => [],
        lacking: async () => ({ every: null, works: false }),
        policy: () => defaultAutoUpdatePolicy(),
        timeZone: () => 'UTC',
        notify: () => undefined,
      };
      const role = new Updater(store.db, refusing(sources, is, seen));
      for (let i = 0; i < 12 * 7; i++, now += 5 * MINUTE) {
        if (i === 12) refuse = refused;
        store.watchPoll(new Date(now));
        await role.tick(new Date(now)).catch(() => undefined);
      }
      return { times: readRoleTimes(store.db, { now: new Date(now), projects: [], commit: () => true }) };
    } finally {
      store.close();
    }
  });

const machineKeeper: Rounds = () =>
  eachRefused(async (refused, seen) => {
    const store = new Store(':memory:');
    let now = START;
    let refuse: string | null = null;
    let drills: Drill[] = [];
    try {
      const newest = { path: '/none/oven.json', at: new Date(START - HOUR).toISOString(), bytes: 1 };
      const sources: MachineSources = {
        here: 'NERV-11',
        minFreeGB: 20,
        sample: async () => ({ load: 1, cores: 8, free: 100 * 1024 ** 3 }),
        programs: async () => [],
        others: async () => [],
        folders: () => [{ id: 'oven', name: 'Oven', changed: false, newest }],
        copies: () => ({ newest: '2030-03-10' }),
        drills: () => drills,
        drill: async () => {
          const one = { backup: 'oven.json', at: new Date(now).toISOString(), bytes: 1, sum: 'a', tables: 1, rows: 1 };
          drills = ['oven', 'copy'].map((folder) => ({ ...one, folder }));
        },
        drillDays: () => 30,
      };
      const keeper = new MachineKeeper(
        store.db,
        refusing(sources, (name) => name === refuse, seen),
        () => 'UTC',
      );
      for (let i = 0; i < 12 * 7; i++, now += 5 * MINUTE) {
        if (i === 18) {
          refuse = refused;
          drills = []; // a restore is due again
        }
        store.watchPoll(new Date(now));
        await keeper.tick(new Date(now)).catch(() => undefined);
      }
      return { times: readRoleTimes(store.db, { now: new Date(now), projects: [], commit: () => true }) };
    } finally {
      store.close();
    }
  });

const planner: Rounds = () =>
  eachRefused(async (refused, seen) => {
    const db = new DatabaseSync(':memory:');
    let now = START;
    let refuse: string | null = null;
    const node = { id: 'alpha:F-001-T01', stepId: 'F-001-T01', repo: 'alpha', kind: 'step', title: 'Hang the lamp' };
    const sources = {
      liveIndexGraph: async () =>
        ({
          state: 'ready',
          unknown: [],
          graph: {
            nodes: [
              {
                ...node,
                state: 'available',
                status: 'planned',
                agentReady: true,
                category: 'code',
                dependsOn: [],
                prs: [],
                claim: null,
              },
            ],
            records: [],
          },
        }) as never,
      codingJobList: async () => [],
      allowances: () => [],
    };
    const role = plannerOf(
      db,
      refusing(sources, (name) => name === refuse, seen),
    );
    // The two kinds of finding that a plan is made of, as the keepers leave them.
    const found = (kind: string) => {
      seen.add(kind);
      return kind === refuse ? { unread: 'No answer.' } : { found: [] };
    };
    for (let i = 0; i < 12 * 7; i++, now += 5 * MINUTE) {
      if (i === 12) refuse = refused;
      const looks = Object.fromEntries(['approvals-open', 'waits-on-done'].map((k) => [k, found(k)]));
      new KeeperStore(db).keep('alpha', looks as never, new Date(now), 'main');
      await role.tick(new Date(now)).catch(() => undefined);
    }
    return { times: readRoleTimes(db, { now: new Date(now), projects: [], commit: () => true }) };
  });

const researcher: Rounds = async () => {
  const c = rulesClones();
  c.commit('hobo', { 'package.json': JSON.stringify({ dependencies: { leaflet: '1.0.0' } }) });
  c.commit('nerv', { 'docs/x.md': 'Invented.' });
  try {
    return await eachRefused(async (refused, seen) => {
      const db = new DatabaseSync(':memory:');
      let now = START + 6 * HOUR; // after its hour
      let refuse: string | null = null;
      // Something new every day: what was looked at once is not opened again.
      const github = (): Record<string, unknown> => {
        const day = new Date(now).toISOString();
        const found = { full_name: `maps/free-${day.slice(8, 10)}`, pushed_at: day, license: { spdx_id: 'MIT' } };
        return {
          search: { items: [found] },
          readme: { content: Buffer.from('A planner').toString('base64') },
          latest: { tag_name: `v${day.slice(8, 10)}`, published_at: day, body: 'Faster' },
          repository: { license: { spdx_id: 'MIT' } },
        };
      };
      const sources = {
        projects: async () => ['hobo', 'nerv'],
        language: () => 'en' as const,
        timeZone: () => 'UTC',
        ask: async () => ({ text: '{"finds":[]}', tokens: 9 }),
        gh: async (args: string[]) => {
          const read = ['search', 'readme', 'latest'].find((k) => args[3]!.includes(k)) ?? 'repository';
          seen.add(read);
          if (read === refuse) throw new Error('invented: HTTP 502');
          return JSON.stringify(github()[read]);
        },
      };
      const { gh, ...others } = sources;
      const asked = refusing(others, (name) => name === refuse, seen);
      const runner = researchRunner({
        projects: () => asked.projects(),
        language: () => asked.language(),
        timeZone: () => asked.timeZone(),
        ask: () => asked.ask(),
        ...{ gh, clones: c.clones, now: () => new Date(now) },
      });
      const settings = () => ({ ...RESEARCH_OFF, on: true, everyDays: 1, timeZone: 'UTC' });
      const role = new Researcher(db, runner, settings, async () => undefined);
      const context = {
        mainBase: true,
        billing: 'subscription',
        subscriptionShare: null,
        apiDaySpentUsd: 0,
        apiDayUsd: 0,
      } as const;
      const clock = new Schedules(db);
      for (let i = 0; i < 4; i++, now += 24 * HOUR) {
        if (i === 2) refuse = refused;
        clock.tick(new Date(now), context);
        await role.tick(new Date(now));
      }
      return { times: readRoleTimes(db, { now: new Date(now - 23 * HOUR), projects: [], commit: () => true }) };
    });
  } finally {
    c.close();
  }
};

/** Its program refuses a live index or a clone it cannot read; one without the hours before, or a silent GitHub, it names. */
const estimator: Rounds = () =>
  eachRefused(async (refused, seen) => {
    const db = new DatabaseSync(':memory:');
    let now = START;
    let refuse: string | null = null;
    let told = false;
    const refuses = (read: string) => {
      seen.add(read);
      return read === refuse;
    };
    const role = new Estimator(
      db,
      async () => {
        if (refuses('the live index or a clone')) throw new Error('invented: no answer');
        const index = !refuses('the hours before');
        const [doubt, why] = refuses('GitHub') ? (['failed', 'invented: HTTP 502'] as const) : [null, null];
        const alpha = { project: 'alpha', before: 9, after: 8, changed: 2, few: 0, doubt, why, pr: null, taken: 0 };
        const at = new Date(now).toISOString();
        return {
          at,
          digest: 'a',
          samples: 9,
          index,
          commits: { alpha: sha(1) },
          projects: [alpha],
          todo: [],
          fetched: { alpha: at },
        };
      },
      () => 'UTC',
      async () => void (told = true),
      () => null,
    );
    const clock = new Schedules(db);
    const free = { mainBase: true, billing: 'subscription', subscriptionShare: null, apiDaySpentUsd: 0, apiDayUsd: 0 };
    // Three weeks; its reads are refused after the first.
    for (let i = 0; i < 2 * 21; i++, now += 12 * HOUR) {
      if (i === 2 * 7) refuse = refused;
      clock.tick(new Date(now), free as Parameters<Schedules['tick']>[1]);
      await role.tick(new Date(now));
    }
    return { times: readRoleTimes(db, { now: new Date(now), projects: [], commit: () => true }), told };
  });

/** Each role that is seen: how its reads are refused, or why it has none. */
const READS: Record<string, Rounds | string> = {
  'harness': keepers,
  'project': keepers,
  'bricks': keepers,
  'coordinator': keepers,
  'dispatcher': keepers,
  'project-keeper': keepers,
  'scheduler': 'it starts the looks and reads nothing itself; without what they leave it is not proven',
  'silent-look': 'it reads one clock, the last round, and keeps its own run',
  'coding-pilots': 'a run is judged by the commit NERV found on its branch',
  'eva-machines': 'NERV writes the receipt itself',
  'misato': 'a message is judged by the owner opening it',
  'owner': 'he reads by himself',
  reviewer,
  lander,
  updater,
  'machine-keeper': machineKeeper,
  planner,
  researcher,
  estimator,
};

test('F-256-T15: every role that is seen says here how its reads are refused, or that it has none', () => {
  assert.deepEqual(Object.keys(READS).sort(), ROLES.flatMap((r) => (r.seen ? [r.id] : [])).sort());
});

for (const rounds of new Set(Object.values(READS)))
  if (typeof rounds !== 'string') {
    const ids = Object.keys(READS).filter((id) => READS[id] === rounds);
    test(`F-256-T15: ${ids.join(', ')}: with any one read refused it is never done, and it is told`, async () => {
      const all = await rounds();
      assert.ok(all.length > 3, 'its reads were seen');
      const wrong: string[] = [];
      for (const { read, times, of = ids, told } of all)
        for (const id of of) {
          const result = times.roles[id]!.result;
          const well = result === 'done' || result === 'found';
          const named = told || roleStalls(times).some((s) => s.key === `role:${id}`);
          const own = 'record' in ROLES.find((r) => r.id === id)!.seen!.evidence;
          if (read === null ? !well || named : well) wrong.push(`${id}: ${read ?? 'nothing'} refused: ${result}`);
          else if (read !== null && own && !named) wrong.push(`${id}: ${read} refused: ${result}, and nobody is told`);
        }
      assert.deepEqual(wrong, []);
    });
  }

test('F-256-T15: with no index, no GitHub and no clone every reading of the keepers says that it is not read', async () => {
  const no = async () => Promise.reject(new Error('invented'));
  const readers = keeperReaders({
    index: { liveIndexHealth: no, liveIndexGaps: no },
    folders: () => [],
    known: () => ['nerv'],
    clones: '/none',
    gh: no,
  });
  assert.equal((await readers.projects()).complete, false);
  const readings = Object.entries(await readers.look('nerv', { night: false }));
  const hourly = looksAt('nerv').filter((d) => d.look === 'hourly');
  assert.deepEqual(readings.map(([kind]) => kind).sort(), hourly.map((d) => d.id).sort());
  for (const [kind, reading] of readings) assert.ok('unread' in reading, kind);
});
