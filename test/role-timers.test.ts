// A role's timer that throws ends NERV: an unreadable config.json did, out of the lander's. Every timer of a role goes
// through src/watch-rounds.ts, which says the fault and looks again at the next one.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { later, rounds } from '../src/watch-rounds.ts';

const SRC = new URL('../src/', import.meta.url);
const ROLE =
  /^(lander|landing|auto-land|may-land|owner-answer|pr-review|review|updater|update|keeper|machine|role|planner|research|live-helpers|held-watch|queue-supervisor).*\.ts$/;
/** Timers with a guard of their own. */
const OWN: Record<string, string> = {
  'update-drain.ts': 'it catches a busy database itself',
  'update-progress.ts': 'it draws a line in the terminal, in no service',
  'update-scheduler.ts': 'its tick is a promise whose failure goes to onError',
};

/** A wait that only settles the promise around it: nothing in it can throw. */
const WAIT =
  /new Promise(?:<[^()]*>)?\(\(?(\w+)\)? => (?:\(?\w+ = )?set(?:Timeout|Immediate)\((?:\1\b|\(\) => \1\(\w*\)[,)])/g;
/** The same wait from Node itself, under a name of its own: it answers with a promise. */
const PAUSE = /^import \{ setTimeout as \w+ \} from 'node:timers\/promises';$/m;
/** Whether a source has a timer of any kind that is neither such a wait nor behind src/watch-rounds.ts. */
const bare = (source: string): boolean =>
  /(?<!typeof )\bset(?:Interval|Timeout|Immediate)\b/.test(source.replace(WAIT, '').replace(PAUSE, ''));

test('no role has a timer without a guard', () => {
  const files = readdirSync(SRC).filter((f) => ROLE.test(f));
  assert.ok(files.length > 20);
  const found = files.filter((f) => !OWN[f] && bare(readFileSync(new URL(f, SRC), 'utf8')));
  assert.deepEqual(found, [], 'use rounds() or later() of src/watch-rounds.ts');
});

test('F-256-T37: the check refuses every kind of timer, and lets a plain wait be', () => {
  for (const source of [
    'setInterval(look, 5);',
    'setTimeout(() => this.look(), 5);',
    'setTimeout(() => look(), 5);',
    'setTimeout(look, 5).unref();',
    'const t = setTimeout(() => {\n  over = true;\n  end();\n}, 5);',
    'setImmediate(() => this.look());',
    'setImmediate(look);',
    'new Promise((done) => setTimeout(() => look(done), 5));',
    'new Promise((done) => setTimeout(() => done(look()), 5));',
    'new Promise((done) => setTimeout(done, 5)); setImmediate(look);',
  ])
    assert.ok(bare(source), source);
  for (const source of [
    'await new Promise((done) => setTimeout(done, 5));',
    'await new Promise<void>((done) => setImmediate(done));',
    'new Promise<null>((done) => (timer = setTimeout(() => done(null), 5)));',
    'let timer: ReturnType<typeof setTimeout> | undefined;',
    "import { setTimeout as sleep } from 'node:timers/promises';",
    "later('Look', look, 5);",
  ])
    assert.ok(!bare(source), source);
});

test('F-256-T37: a look that does not end is said once, with its name, until it ends', async (t) => {
  const said = t.mock.method(console, 'error', () => undefined);
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const lines = () => said.mock.calls.map((c) => String(c.arguments[0]));
  const MINUTE = 60_000;
  let looks = 0;
  let end = () => {};
  const timer = rounds('Invented look', () => (looks++, new Promise<void>((done) => (end = done))), 5 * MINUTE);
  t.mock.timers.tick(5 * MINUTE);
  t.mock.timers.tick(29 * MINUTE);
  assert.deepEqual(lines(), [], 'within its limit');
  t.mock.timers.tick(MINUTE);
  t.mock.timers.tick(120 * MINUTE);
  assert.equal(looks, 1);
  assert.deepEqual(lines(), ['Invented look has not ended after 30 minutes.']);
  // It ends: the next look comes, and is said again only when it hangs too.
  end();
  await new Promise((done) => setImmediate(done));
  t.mock.timers.tick(5 * MINUTE);
  assert.equal(looks, 2);
  end();
  await new Promise((done) => setImmediate(done));
  clearInterval(timer);
  t.mock.timers.tick(120 * MINUTE);
  assert.equal(lines().length, 1);
  later('Invented one', () => new Promise(() => undefined), MINUTE);
  t.mock.timers.tick(MINUTE);
  t.mock.timers.tick(120 * MINUTE);
  assert.deepEqual(lines().slice(1), ['Invented one has not ended after 30 minutes.']);
});

test('a look that throws, at once or later, is said, and the next one comes', async (t) => {
  const said = t.mock.method(console, 'error', () => undefined);
  let looks = 0;
  const timer = rounds(
    'Invented look',
    () => {
      if (++looks === 1) throw new Error('config.json cannot be read');
      return Promise.reject(new Error('later'));
    },
    5,
  );
  later(
    'Invented one',
    () => {
      throw new Error('once');
    },
    5,
  );
  for (let i = 0; i < 100 && looks < 3; i++) await new Promise((r) => setTimeout(r, 5));
  clearInterval(timer);
  assert.ok(looks >= 3);
  const lines = said.mock.calls.map((c) => String(c.arguments[0]));
  for (const line of [
    'Invented look failed: config.json cannot be read',
    'Invented look failed: later',
    'Invented one failed: once',
  ])
    assert.ok(lines.includes(line), line);
});
