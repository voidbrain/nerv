// F-200-T01: a project's backlog in the Workshop, pure parts: the records the work_graph answer serves
// (coordinator:F-033-T34) read and validated, then ordered as the solution order places their steps, then by priority,
// with done records folded at the end. Neutral invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import {
  ALL_PROJECTS,
  backlogCells,
  backlogRows,
  backlogSort,
  percentDone,
  type BacklogRow,
} from '../src/backlog-records.ts';
import type { Forecast } from '../src/forecast.ts';

const step = (id: string, extra: Record<string, unknown> = {}) => ({
  id: `alpha:${id}`,
  repo: 'alpha',
  stepId: id,
  parent: id.slice(0, 5),
  kind: 'step',
  title: `Invented ${id}`,
  state: 'available',
  areas: ['core'],
  area: 'core',
  remainingHours: 2,
  ...extra,
});
const record = (id: string, priority: unknown, extra: Record<string, unknown> = {}) => ({
  id: `alpha:${id}`,
  repo: 'alpha',
  recordId: id,
  title: `Invented ${id}`,
  kind: id[0],
  priority,
  status: 'Open',
  steps: 2,
  stepsDone: 1,
  ...extra,
});

describe('F-200-T01 records in the work_graph answer', () => {
  it('reads each record and drops one with a malformed id; none from an older index', () => {
    const g = readWorkGraphAnswer({
      version: 1,
      nodes: [],
      edges: [],
      records: [
        record('F-001', 'P2'),
        record('B-002', 'P9', { steps: -1, stepsDone: 'x' }),
        { id: 'not an id', repo: 'alpha', recordId: 'x' },
      ],
    });
    assert.deepEqual(g.records, [
      {
        id: 'alpha:F-001',
        repo: 'alpha',
        recordId: 'F-001',
        title: 'Invented F-001',
        kind: 'F',
        priority: 'P2',
        status: 'Open',
        steps: 2,
        stepsDone: 1,
      },
      {
        id: 'alpha:B-002',
        repo: 'alpha',
        recordId: 'B-002',
        title: 'Invented B-002',
        kind: 'B',
        priority: null,
        status: 'Open',
        steps: 0,
        stepsDone: 0,
      },
    ]);
    assert.deepEqual(readWorkGraphAnswer({ version: 1, nodes: [], edges: [] }).records, []);
  });
});

describe('F-200-T01 backlog rows', () => {
  const g = readWorkGraphAnswer({
    version: 1,
    nodes: [
      step('F-001-T02', { placement: 5 }),
      step('F-001-T01', { state: 'done', remainingHours: 0 }),
      step('B-002-T01', { placement: 2, remainingHours: 1.5, areas: ['speed'], area: 'speed' }),
      step('F-003-T01', { placement: 5 }),
      step('beta-F', { repo: 'beta', id: 'beta:F-009-T01', stepId: 'F-009-T01', parent: 'F-009' }),
    ],
    edges: [],
    records: [
      record('F-001', 'P2'),
      record('F-003', 'P1', { steps: 1, stepsDone: 0 }),
      record('B-002', 'P3', { steps: 1, stepsDone: 0 }),
      record('F-004', 'P1', { status: 'Closed', steps: 1, stepsDone: 1 }),
      record('F-005', null, { steps: 0, stepsDone: 0 }),
      { ...record('F-009', 'P1'), id: 'beta:F-009', repo: 'beta' },
    ],
  });
  const day = Date.UTC(2026, 11, 14);
  const f: Forecast = {
    items: [
      { id: 'alpha:F-001-T02', workEnd: day, workEndHigh: day + 86_400_000, atLeast: false },
      { id: 'alpha:B-002-T01', workEnd: day - 86_400_000, workEndHigh: day, atLeast: true },
    ].map((i) => ({
      ...i,
      title: '',
      area: 'core',
      areaRank: null,
      pinned: false,
      lane: 'agent',
      queue: 1,
      start: 0,
      critical: false,
    })),
    sessions: [],
    nights: [],
    last: null,
  };
  const rows = backlogRows(g.records, g.nodes, f, 'alpha');

  it('orders open records by their first placed step, then priority, then ID; done records fold at the end', () => {
    assert.deepEqual(
      rows.map((r) => [r.recordId, r.done]),
      [
        ['B-002', false],
        ['F-003', false],
        ['F-001', false],
        ['F-005', false],
        ['F-004', true],
      ],
    );
  });

  it('gives each record its area, steps in order, hours left and forecast end', () => {
    const f001 = rows.find((r) => r.recordId === 'F-001')!;
    assert.deepEqual(
      { ...f001 },
      {
        id: 'alpha:F-001',
        repo: 'alpha',
        recordId: 'F-001',
        title: 'Invented F-001',
        kind: 'F',
        priority: 'P2',
        status: 'Open',
        area: 'core',
        steps: 2,
        stepsDone: 1,
        hoursLeft: 2,
        end: day,
        endHigh: day + 86_400_000,
        atLeast: false,
        done: false,
        stepIds: ['alpha:F-001-T02', 'alpha:F-001-T01'],
        areaRank: null,
        otherAreas: [],
      },
    );
    const b002 = rows.find((r) => r.recordId === 'B-002')!;
    assert.deepEqual([b002.area, b002.hoursLeft, b002.atLeast], ['speed', 1.5, true]);
    const f005 = rows.find((r) => r.recordId === 'F-005')!;
    assert.deepEqual([f005.area, f005.end, f005.stepIds], [null, null, []]);
  });
});

describe('F-201-T01 backlog table cells', () => {
  const row = (extra: Partial<BacklogRow> = {}): BacklogRow => ({
    id: 'alpha:F-001',
    repo: 'alpha',
    recordId: 'F-001',
    title: 'Invented F-001',
    kind: 'F',
    priority: 'P2',
    status: 'Open',
    steps: 3,
    stepsDone: 1,
    area: 'core',
    hoursLeft: 2.25,
    end: 0,
    endHigh: Date.UTC(2026, 11, 14),
    atLeast: true,
    done: false,
    stepIds: [],
    areaRank: null,
    otherAreas: [],
    ...extra,
  });
  const words = {
    mark: '🌱',
    project: 'Alpha',
    alsoIn: '{area}, also {others}',
    feature: 'feature',
    bug: 'bug',
    status: { Open: 'Open' },
    steps: '{done} of {total} steps',
    hoursLeft: '{h} h',
    atLeast: 'at least',
    none: '–',
    date: (ms: number) => new Date(ms).toISOString().slice(0, 10),
  };

  it('gives one cell per column, % done among them', () => {
    assert.deepEqual(backlogCells(row(), words), {
      id: '🌱 F-001',
      project: 'Alpha',
      title: 'Invented F-001',
      kind: 'feature',
      priority: 'P2',
      status: 'Open',
      area: 'core',
      steps: '1 of 3 steps',
      percent: '33%',
      hours: '2.3 h',
      ends: 'at least 2026-12-14',
    });
  });

  it('sorts the order, priority, % done, hours left and end by value (B-340-T01)', () => {
    assert.deepEqual(backlogSort(row(), 3), { order: 3, priority: 2, percent: 33, hours: 2.25, ends: row().endHigh });
    assert.deepEqual(backlogSort(row({ priority: null, steps: 0, stepsDone: 0, done: true, endHigh: null }), 1), {
      order: 1,
      priority: 9,
      percent: -1,
      hours: 0,
      ends: Number.MAX_SAFE_INTEGER,
    });
  });

  it('names the other areas of a record whose steps span two (F-201-T03)', () => {
    assert.equal(backlogCells(row({ otherAreas: ['speed'] }), words).area, 'core, also speed');
  });

  it('marks what a record does not have, and a done record has no hours left', () => {
    const cells = backlogCells(
      row({
        kind: 'B',
        priority: null,
        status: 'Closed',
        area: null,
        steps: 0,
        stepsDone: 0,
        done: true,
        endHigh: null,
      }),
      words,
    );
    assert.deepEqual(
      [cells.kind, cells.priority, cells.status, cells.area, cells.percent, cells.hours, cells.ends],
      ['bug', '–', 'Closed', '–', '–', '–', '–'],
    );
    assert.equal(percentDone({ steps: 2, stepsDone: 2 }), 100);
    assert.equal(percentDone({ steps: 0, stepsDone: 0 }), null);
  });
});

describe('F-201-T03 all projects together', () => {
  const g = readWorkGraphAnswer({
    version: 1,
    nodes: [
      step('F-001-T01', { placement: 1, areaRank: 2, areas: ['speed'], area: 'speed' }),
      step('F-001-T02', { placement: 4, areaRank: 0, areas: ['core'], area: 'core' }),
      step('B-002-T01', { placement: 3, areaRank: 2, areas: ['speed'], area: 'speed' }),
      step('F-003-T01', { placement: 3, areaRank: 2, areas: ['speed'], area: 'speed' }),
      step('beta-F', {
        repo: 'beta',
        id: 'beta:F-009-T01',
        stepId: 'F-009-T01',
        parent: 'F-009',
        placement: 5,
        areaRank: 0,
      }),
      step('beta-B', {
        repo: 'beta',
        id: 'beta:B-008-T01',
        stepId: 'B-008-T01',
        parent: 'B-008',
        placement: 2,
        areaRank: 2,
        areas: ['speed'],
        area: 'speed',
      }),
    ],
    edges: [],
    records: [
      record('F-001', 'P2'),
      record('B-002', 'P3', { steps: 1, stepsDone: 0 }),
      record('F-003', 'P1', { steps: 1, stepsDone: 0 }),
      { ...record('F-009', 'P1'), id: 'beta:F-009', repo: 'beta' },
      { ...record('B-008', 'P1'), id: 'beta:B-008', repo: 'beta' },
      record('F-004', 'P1', { status: 'Closed', steps: 1, stepsDone: 1 }),
    ],
  });
  const f: Forecast = { items: [], sessions: [], nights: [], last: null };
  const rows = backlogRows(g.records, g.nodes, f, ALL_PROJECTS);

  it('lists every project, by area rank, then Workshop order, then priority; done ones at the end', () => {
    assert.deepEqual(
      rows.map((r) => r.id),
      ['alpha:F-001', 'beta:F-009', 'beta:B-008', 'alpha:F-003', 'alpha:B-002', 'alpha:F-004'],
    );
  });

  it('puts a record whose steps span two areas under its first-ranked area and names the other', () => {
    const f001 = rows.find((r) => r.id === 'alpha:F-001')!;
    assert.deepEqual([f001.area, f001.areaRank, f001.otherAreas], ['core', 0, ['speed']]);
    assert.deepEqual(rows.find((r) => r.id === 'alpha:F-003')!.otherAreas, []);
  });
});
