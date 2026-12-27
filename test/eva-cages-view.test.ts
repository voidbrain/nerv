import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cagesView, cagesWords } from '../src/eva-cages-view.ts';
import type { EvaInstanceInfo, EvaInstancesSnapshot, EvaMachineInstances } from '../src/eva-pool.ts';

const job = (over: Partial<EvaInstanceInfo>): EvaInstanceInfo => ({
  jobId: 'j1',
  evaClass: 'eva-01',
  pilot: 'ada',
  state: 'running',
  ...over,
});
const machine = (over: Partial<EvaMachineInstances>): EvaMachineInstances => ({
  machineId: 'm1',
  machineName: 'NERV-01',
  self: true,
  online: true,
  reported: true,
  limits: { instances: 4, memoryMb: 1024, modelSlots: 1 },
  instances: [],
  ...over,
});
const body = (...machines: EvaMachineInstances[]): EvaInstancesSnapshot => ({ machines });

test('F-130-T31: the four cages, busy or idle, with their jobs in words', () => {
  const view = cagesView(
    body(machine({ instances: [job({ sortieId: 'S-1' }), job({ jobId: 'j2', pilot: null, state: 'waiting' })] })),
    'en',
  );
  assert.equal(view.summary, '2 active · 1 machine');
  assert.deepEqual(
    view.cages.map((c) => [c.name, c.label, c.state, c.beats, c.jobs.length]),
    [
      ['EVA-00', 'Shadow', 'idle', true, 0],
      ['EVA-01', 'Bounded', '2 active', true, 2],
      ['EVA-02', 'Full grant', 'idle', true, 0],
      ['EVA-03', 'Quarantine', 'idle', true, 0],
    ],
  );
  assert.ok(view.cages[1]!.rate > view.cages[0]!.rate, 'work beats faster');
  assert.deepEqual(view.cages[1]!.jobs, [
    { id: 'm1:j1', pilot: 'ada', line: 'j1 · S-1', state: 'RUNNING', tone: 'ok' },
    { id: 'm1:j2', pilot: 'unassigned', line: 'j2', state: 'WAITING', tone: 'warn' },
  ]);
  assert.deepEqual(view.machines, [
    { id: 'm1', name: 'NERV-01', online: true, line: 'this machine · 2/4 slots', note: '' },
  ]);
});

test('F-130-T31: more machines name where a job runs; one that does not report says so', () => {
  const view = cagesView(
    body(
      machine({}),
      machine({ machineId: 'm2', machineName: 'NERV-02', self: false, instances: [job({ state: 'uncertain' })] }),
      machine({ machineId: 'm3', machineName: 'NERV-03', self: false, online: false, reported: false }),
    ),
    'en',
  );
  assert.deepEqual(view.cages[1]!.jobs, [
    { id: 'm2:j1', pilot: 'ada', line: 'j1 · @NERV-02', state: 'UNCERTAIN', tone: 'danger' },
  ]);
  assert.equal(view.machines[2]!.note, 'Not reported by this machine');
});

test('F-130-T31: with no machine online every heartbeat stops', () => {
  for (const snapshot of [null, body(machine({ online: false }))]) {
    const view = cagesView(snapshot, 'it');
    assert.ok(view.cages.every((c) => !c.beats && c.state === 'non in linea'));
  }
  assert.equal(cagesWords('it', true).title, 'Gabbie EVA · battito');
  assert.equal(cagesWords('en', false).title, 'Sandboxes · heartbeat');
});
