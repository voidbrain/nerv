import assert from 'node:assert/strict';
import test from 'node:test';
import { codingPilots } from '../src/coding-pilots.ts';
import { proposePilot, stepKind } from '../src/coding-pilot-proposal.ts';

const { pilots } = codingPilots();

test('a small text goes to the pilot that takes repairs, and the reason says so', () => {
  const step = { size: 'small', files: ['docs/work/records/F-001.md'] } as const;
  assert.equal(stepKind(step), 'repair');
  const p = proposePilot(step, pilots);
  assert.equal(p.pilot?.id, 'fixer');
  assert.match(p.why, /small/);
  assert.match(p.why, /Fixer/);
});

test('a large change goes to the pilot that takes architecture', () => {
  const step = { size: 'large', files: ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts'] } as const;
  assert.equal(stepKind(step), 'architecture');
  assert.equal(proposePilot(step, pilots).pilot?.id, 'architect');
});

test('pages and components go to Interface; a step that may not change goes to Scout', () => {
  assert.equal(proposePilot({ size: 'medium', files: ['web/src/app/page.ts'] }, pilots).pilot?.id, 'interface');
  assert.equal(
    proposePilot({ size: 'medium', files: ['src/a.ts'], capabilities: ['read-only'] }, pilots).pilot?.id,
    'scout',
  );
});

test('what a pilot finished before ranks pilots that take the same kind', () => {
  const two = [...pilots, { ...pilots.find((p) => p.id === 'builder')!, id: 'builder-2', name: 'Builder 2' }];
  const history = {
    builder: { runs: 4, finished: 1, repeats: 3, tokens: 900, minutes: 80 },
    'builder-2': { runs: 4, finished: 4, repeats: 0, tokens: 700, minutes: 40 },
  };
  const p = proposePilot({ size: 'medium', files: ['src/a.ts'] }, two, { history });
  assert.equal(p.pilot?.id, 'builder-2');
  assert.match(p.why, /4 of 4/);
});

test('a local model is proposed only for a kind it passed', () => {
  const local = {
    ...pilots.find((p) => p.id === 'fixer')!,
    id: 'local-fixer',
    name: 'Local',
    runner: 'opencode-local' as const,
  };
  const list = [local, ...pilots.filter((p) => p.id !== 'fixer')];
  const step = { size: 'small', files: ['README.md'] } as const;
  assert.equal(proposePilot(step, list, { passedLocal: [] }).pilot, null);
  assert.equal(proposePilot(step, list, { passedLocal: ['repair'] }).pilot?.id, 'local-fixer');
});

test('a job that failed on a local model goes back with the reason, never to a paid model', () => {
  const local = {
    ...pilots.find((p) => p.id === 'fixer')!,
    id: 'local-fixer',
    name: 'Local',
    runner: 'opencode-local' as const,
  };
  const step = { size: 'small', files: ['README.md'], failed: { pilot: 'local-fixer', reason: 'tests red' } } as const;
  const p = proposePilot(step, [local, ...pilots], { passedLocal: ['repair'] });
  assert.equal(p.pilot, null);
  assert.match(p.why, /tests red/);
  assert.match(p.why, /no paid model/);
});

test('a job that failed on a paid pilot is not offered to the same pilot again', () => {
  const two = [...pilots, { ...pilots.find((p) => p.id === 'builder')!, id: 'builder-2', name: 'Builder 2' }];
  const step = { size: 'medium', files: ['src/a.ts'], failed: { pilot: 'builder', reason: 'checks red' } } as const;
  assert.equal(proposePilot(step, two).pilot?.id, 'builder-2');
});
