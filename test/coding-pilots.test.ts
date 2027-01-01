import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { codingPilots } from '../src/coding-pilots.ts';
import { readConfig } from '../src/config.ts';
import { parseQueueRuns } from '../src/queue-runs.ts';
import { Store } from '../src/store.ts';

const SIX = ['scout', 'fixer', 'builder', 'interface', 'architect', 'reviewer'];
const ids = (own?: Record<string, unknown>) => codingPilots(own).pilots.map((p) => p.id);
const pilot = (id: string, own?: Record<string, unknown>) => codingPilots(own).pilots.find((p) => p.id === id);

describe('F-193-T15 the coding pilots', () => {
  it('starts with six, each with a program, a model, rights and the steps it takes', () => {
    const { pilots, refused } = codingPilots();
    assert.deepEqual(
      pilots.map((p) => p.id),
      SIX,
    );
    assert.deepEqual(refused, []);
    for (const p of pilots) assert.ok(p.name && p.runner && p.model && p.rights.length && p.takes.length, p.id);
  });

  it('lets only the pilots that build change files', () => {
    const changing = codingPilots().pilots.filter((p) => p.rights.includes('change'));
    assert.deepEqual(
      changing.map((p) => p.id),
      ['fixer', 'builder', 'interface', 'architect'],
    );
    assert.deepEqual(pilot('reviewer')?.rights, ['read', 'search', 'tests']);
  });

  it('changes only what the settings name', () => {
    const changed = pilot('builder', { builder: { name: 'Mason', rights: ['read', 'change'] } });
    assert.deepEqual(changed, { ...pilot('builder'), name: 'Mason', rights: ['read', 'change'] });
  });

  it('leaves the old model and effort behind when the program changes', () => {
    const changed = pilot('builder', { builder: { runner: 'codex' } });
    assert.equal(changed?.runner, 'codex');
    assert.equal(changed?.model, 'default');
    assert.equal(changed?.effort, undefined);
  });

  it('adds a pilot of the owner after the six', () => {
    const own = { typist: { name: 'Typist', runner: 'codex', rights: ['read', 'change'], takes: ['repair'] } };
    assert.deepEqual(ids(own), [...SIX, 'typist']);
    assert.equal(pilot('typist', own)?.model, 'default');
  });

  const bad: [string, unknown, RegExp][] = [
    ['no object', 'codex', /an object/],
    ['an unknown setting', { colour: 'red' }, /colour/],
    ['an empty name', { name: ' ' }, /name/],
    ['an unknown program', { runner: 'gemini' }, /runner is one of claude/],
    ['a model of another program', { runner: 'codex', model: 'claude-opus-5-5' }, /codex offers/],
    ['an unknown effort', { effort: 'huge' }, /effort is one of low/],
    ['an effort for a program that takes none', { runner: 'codex', effort: 'high' }, /codex takes no effort/],
    ['an unknown right', { rights: ['read', 'push'] }, /rights/],
    ['a right named twice', { rights: ['read', 'read'] }, /rights/],
    ['no kind of step', { takes: [] }, /takes/],
  ];
  for (const [what, entry, reason] of bad)
    it(`refuses ${what} with its reason, and the others stay`, () => {
      const { pilots, refused } = codingPilots({ fixer: entry, scout: { name: 'Finder' } });
      assert.deepEqual(
        pilots.map((p) => p.id),
        SIX.filter((id) => id !== 'fixer'),
      );
      assert.equal(pilots[0]?.name, 'Finder');
      assert.deepEqual(
        refused.map((r) => r.id),
        ['fixer'],
      );
      assert.match(refused[0]!.reason, reason);
    });

  it('refuses a new pilot with a bad id or without what it needs', () => {
    const whole = { name: 'Typist', runner: 'codex', rights: ['read'], takes: ['repair'] };
    const { refused } = codingPilots({ 'My Pilot': whole, typist: { ...whole, runner: undefined } });
    assert.deepEqual(
      refused.map((r) => r.id),
      ['My Pilot', 'typist'],
    );
    assert.match(refused[0]!.reason, /id/);
    assert.match(refused[1]!.reason, /runner/);
  });
});

describe('F-193-T15 the coding pilots in the settings', () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'nerv-coding-pilots-'));
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));
  const write = (config: object) => writeFileSync(join(home, 'config.json'), JSON.stringify(config));

  it('a bad entry does not stop NERV, and doctor says why it is refused', () => {
    write({ codingPilots: { fixer: { runner: 'gemini' }, builder: { name: 'Mason' } } });
    const store = new Store(join(home, 'nerv.sqlite'), undefined, { home });
    try {
      const { codingPilots: told } = store.doctor() as { codingPilots?: ReturnType<typeof codingPilots> };
      assert.equal(told?.pilots.find((p) => p.id === 'builder')?.name, 'Mason');
      assert.deepEqual(
        told?.refused.map((r) => r.id),
        ['fixer'],
      );
    } finally {
      store.close();
    }
  });

  it('refuses a list that is not an object by its name', () => {
    write({ codingPilots: ['fixer'] });
    assert.throws(() => readConfig(home), /Invalid codingPilots/);
  });

  it('a queue without a pilot runs as today', () => {
    const run = { runner: 'codex', model: 'gpt-6-luna', start: 'now', queue: 1 };
    assert.deepEqual(parseQueueRuns([run]), [run]);
    write({ queueRunner: { runner: 'codex', model: 'gpt-6-luna' }, codingPilots: { builder: { name: 'Mason' } } });
    assert.deepEqual(readConfig(home).queueRunner, { runner: 'codex', model: 'gpt-6-luna' });
  });
});
