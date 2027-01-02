// B-651-T03: one repair for one alert: what Dependabot has a pull request for is no step of the keepers. Invented projects.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { evidenceOf } from '../src/keeper-evidence.ts';
import { inItalian } from '../src/notice-italian.ts';
import { at, keeperWorld, NIGHT, one } from './fixtures/keeper-round.ts';

const H = (h: number) => new Date(Date.parse(NIGHT) + h * 3_600_000).toISOString();
const ALERTS = [one('Security alerts are open.', 'alerts')];
const oven = { name: 'oven', ecosystem: 'npm', fixed: '11.0.25' };
const lamp = { name: '@home/lamp', ecosystem: 'npm', fixed: '2.1.0' };
const single = (number: number, to = '11.0.31') => ({
  number,
  title: `chore(deps): bump oven from 11.0.20 to ${to}`,
  body: `Bumps [oven](https://example.com/oven) from 11.0.20 to ${to}.`,
});
const group = {
  number: 14,
  title: 'chore(deps): bump the small-updates group with 2 updates',
  body: 'Bumps the small-updates group with 2 updates.\n\nUpdates `oven` from 11.0.20 to 11.0.31\n\nUpdates `@home/lamp` from 2.0.0 to 2.1.4\n',
};

type Published = Record<string, [version: string, days: number, deprecated?: true][]>;
/** Ages in days, at NIGHT. */
const npm = (all: Published) => async (name: string) =>
  (all[name] ?? assert.fail(`not expected: ${name}`)).map(([version, days, deprecated]) => ({
    version,
    at: H(-24 * days),
    deprecated: !!deprecated,
  }));
const OLD: Published = { oven: [['11.0.25', 30]], '@home/lamp': [['2.1.0', 30]] };

interface Hub {
  alerts: object[];
  prs: object[];
}
const read = (hub: Hub, repo = 'alpha', published = OLD) =>
  evidenceOf(
    new DatabaseSync(':memory:'),
    async (args) => {
      if (args[0] === 'api') return JSON.stringify(hub.alerts);
      assert.equal(args.slice(0, 2).join(' '), 'pr list');
      assert.ok(args.includes('app/dependabot') && args.includes('open'), args.join(' '));
      return JSON.stringify(hub.prs);
    },
    { repo, kind: 'security-alerts', subjects: ['alerts'] },
    at(NIGHT),
    npm(published),
  );

test('an open pull request of Dependabot that brings the repair is named, alone or in a group', async () => {
  for (const pr of [single(12), group]) {
    const said = await read({ alerts: [oven], prs: [pr] });
    assert.ok('held' in said, JSON.stringify(said));
    assert.match(said.held, new RegExp(`Dependabot.*#${pr.number}`));
  }
  // One that stops below the repair, or is for another package, repairs nothing.
  for (const pr of [single(12, '11.0.24'), { ...single(12), title: 'bump ovens from 1.0.0 to 12.0.0', body: '' }]) {
    const said = await read({ alerts: [oven], prs: [pr] });
    assert.ok('text' in said && /oven to 11\.0\.25/.test(said.text), JSON.stringify(said));
  }
  const both = await read({ alerts: [oven, lamp], prs: [single(12)] });
  assert.ok('text' in both && /lamp to 2\.1\.0/.test(both.text) && !/oven/.test(both.text), JSON.stringify(both));
});

test('the version asked for is the newest that repairs it, a week old, in the same line', async () => {
  const of = async (published: Published[string]) => {
    const said = await read({ alerts: [oven], prs: [] }, 'alpha', { oven: published });
    return 'text' in said ? /oven to (\S+?)[. ]*(?:or newer\.)?$/.exec(said.text)?.[1] : JSON.stringify(said);
  };
  const line: Published[string] = [
    ['11.0.9', 90],
    ['11.0.25', 40],
    ['11.0.30', 8],
    ['11.0.31', 7],
    ['11.0.32', 6],
  ];
  assert.equal(await of(line), '11.0.31');
  assert.equal(await of([...line, ['12.0.0', 30], ['11.1.0-beta.1', 30], ['11.0.40', 30, true]]), '11.0.31');
  // A repair does not wait: with none old enough, the first that repairs it.
  assert.equal(
    await of([
      ['11.0.25', 2],
      ['11.0.26', 1],
    ]),
    '11.0.25',
  );
  const silent = await evidenceOf(
    new DatabaseSync(':memory:'),
    async (args) => JSON.stringify(args[0] === 'api' ? [oven] : []),
    { repo: 'alpha', kind: 'security-alerts', subjects: ['alerts'] },
    at(NIGHT),
    async () => Promise.reject(new Error('asleep')),
  );
  assert.ok('unread' in silent, 'no guess when npm does not answer');
});

test('six projects, five with a pull request: one step, and one question that lists the five, once', async () => {
  const projects = ['alpha', 'beta', 'gamma', 'delta', 'nerv', 'project-harness'];
  const hubs = new Map(projects.map((p, i) => [p, { alerts: [oven], prs: i < 5 ? [single(20 + i)] : [] } as Hub]));
  const s = keeperWorld({ evidence: (ask) => read(hubs.get(ask.repo)!, ask.repo) });
  for (let h = 0; h < 72; h += 2) {
    for (const p of projects) s.look(p, 'security-alerts', ALERTS, H(h));
    await s.tick(H(h));
  }
  assert.deepEqual(
    s.offered().map((n) => n.repo),
    ['project-harness'],
  );
  assert.equal(s.told.length, 1, s.told.join('\n'));
  const asked = s.told[0]!.split('\n').filter((l) => l.startsWith('- '));
  assert.equal(asked.length, 1, s.told[0]);
  for (const [i, p] of projects.slice(0, 5).entries()) assert.ok(asked[0]!.includes(`${p}#${20 + i}`), asked[0]);
  const question = asked[0]!.replace('- (risk) ', '');
  assert.notEqual(inItalian(question), question);
});

test('a pull request that went before the owner was asked is in no question; closed, its package gets a step', async () => {
  const hub: Hub = { alerts: [oven], prs: [single(12)] };
  const s = keeperWorld({ evidence: () => read(hub) });
  s.look('alpha', 'security-alerts', ALERTS);
  await s.tick(NIGHT);
  assert.deepEqual(s.offered(), []);
  hub.prs = [];
  await s.tick(H(1));
  assert.equal(s.offered().length, 1);
  await s.tick(H(10));
  assert.deepEqual(s.told, []);
  // Merged, and the look no longer has the alert.
  const m = keeperWorld({ evidence: () => read({ alerts: [oven], prs: [single(12)] }) });
  m.look('alpha', 'security-alerts', ALERTS);
  await m.tick(NIGHT);
  m.look('alpha', 'security-alerts', [], H(1));
  await m.tick(H(10));
  assert.deepEqual([m.told, m.outcome()[0]!.outcome], [[], 'by-itself']);
});
