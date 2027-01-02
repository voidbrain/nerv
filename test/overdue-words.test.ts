// B-648: a late procedure is said so that it is understood without the code: what is late, how much, since when and
// why, and one line for every project with the same reason. Invented projects.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { scanStalls, stallLines, type StallInput } from '../src/stall-notices.ts';
import { checkStalls, StallLedger, stallsView } from '../src/stall-watch.ts';
import { readHealthAnswer } from '../src/workshop-health.ts';

const now = new Date('2026-12-30T12:00:00Z');
const o = { now, timeZone: 'Europe/Rome' };
const steps = (n: number) => Array.from({ length: n }, (_, i) => `F-001-T${String(i + 1).padStart(2, '0')}`);
const project = (repo: string, ...activities: object[]) => ({
  repo,
  harnessVersion: null,
  lastAudit: null,
  reviews: [],
  activities: activities.map((a) => ({ last: null, next: null, state: 'overdue', evidence: null, ...a })),
});
const late = (n: number, since: string) => ({
  kind: 'backlog-freshness',
  behind: { prs: [1], commits: [], steps: steps(n), since },
});
const weekly = (failed?: object, conclusion = 'failure') => ({
  kind: 'scheduled-workflows',
  workflows: [
    { path: '.github/workflows/ci.yml', days: 7, last: '2026-12-28', conclusion: 'success', state: 'fine' },
    {
      path: '.github/workflows/codeql.yml',
      days: 7,
      last: '2026-12-28',
      conclusion,
      state: 'overdue',
      ...(failed ? { failed } : {}),
    },
  ],
});
const input = (...projects: object[]): StallInput => ({
  now,
  timeZone: 'Europe/Rome',
  nodes: [],
  jobs: [],
  queueAgents: [],
  green: new Map(),
  landers: new Set(),
  landCards: new Set(),
  settings: {},
  health: readHealthAnswer({ version: 1, projects }).projects,
});
const said = (language: 'en' | 'it', ...projects: object[]) =>
  stallLines(
    scanStalls(input(...projects)).stalls.map((s) => ({ ...s, since: s.since ?? now.toISOString() })),
    language,
    o,
  ).map((l) => l.line);

describe('late procedures in words (B-648)', () => {
  it('finished steps that are not closed: how many and since when, one line for every project', () => {
    assert.deepEqual(said('en', project('alpha', late(14, '2026-12-22'))), [
      'Alpha: 14 finished steps are not closed yet, the oldest since 22 Dec.',
    ]);
    assert.deepEqual(said('it', project('alpha', late(1, '2026-12-22'))), [
      'Alpha: 1 passo finito non è ancora chiuso, dal 22 dic.',
    ]);
    const three = [
      project('alpha', late(14, '2026-12-24')),
      project('beta', late(2, '2026-12-22')),
      project('gamma', late(1, '2026-12-28')),
    ];
    assert.deepEqual(said('en', ...three), [
      '17 finished steps are not closed yet, the oldest since 22 Dec: Alpha 14, Beta 2, Gamma 1.',
    ]);
    assert.deepEqual(said('it', ...three), [
      '17 passi finiti non sono ancora chiusi, il più vecchio dal 22 dic: Alpha 14, Beta 2, Gamma 1.',
    ]);
  });

  it('an index that sends no numbers is still said in words', () => {
    assert.deepEqual(said('en', project('alpha', { kind: 'backlog-freshness', next: '2026-12-22' })), [
      'Alpha: finished steps are not closed yet since 22 Dec.',
    ]);
  });

  it('a scheduled run that failed: which one, when and why', () => {
    const failed = {
      run: 'https://example.invalid/1',
      jobs: [{ name: 'Analyze (swift)', conclusion: 'cancelled', step: null }],
    };
    assert.deepEqual(said('en', project('alpha', weekly(failed))), [
      'Alpha: the weekly run of codeql.yml failed on 28 Dec: “Analyze (swift)” was cancelled.',
    ]);
    assert.deepEqual(said('it', project('alpha', weekly(failed))), [
      'Alpha: l’esecuzione settimanale di codeql.yml è fallita il 28 dic: “Analyze (swift)” è stato annullato.',
    ]);
    const step = { run: null, jobs: [{ name: 'review', conclusion: 'failure', step: 'Audit evidence' }] };
    assert.deepEqual(said('en', project('alpha', weekly(step))), [
      'Alpha: the weekly run of codeql.yml failed on 28 Dec: “review” stopped at “Audit evidence”.',
    ]);
    assert.deepEqual(said('en', project('alpha', weekly())), ['Alpha: the weekly run of codeql.yml failed on 28 Dec.']);
    assert.deepEqual(said('en', project('alpha', weekly(undefined, 'success'))), [
      'Alpha: the weekly run of codeql.yml is late: the last one was on 28 Dec.',
    ]);
  });

  it('a closing pull request nobody merged: its number and since when', () => {
    const closing = { kind: 'closing-pull-request', number: 33, since: '2026-12-24' };
    assert.deepEqual(said('en', project('alpha', closing), project('beta', { ...closing, number: 5 })), [
      'The pull requests that close finished steps have waited to be merged since 24 Dec: Alpha #33, Beta #5.',
    ]);
    assert.deepEqual(said('it', project('alpha', closing)), [
      'Alpha: la pull request che chiude i passi finiti aspetta di essere unita dal 24 dic (#33).',
    ]);
  });

  it('every other procedure has its name, one line for the projects that are late with it', () => {
    const audit = (repo: string, due: string) => ({
      ...project(repo),
      reviews: [{ kind: 'audit', last: null, days: 30, due, overdue: true }],
    });
    assert.deepEqual(said('en', audit('alpha', '2026-12-10'), audit('beta', '2026-12-01')), [
      'The health check of Alpha and Beta is late, the oldest since 1 Dec.',
    ]);
    assert.deepEqual(said('it', audit('alpha', '2026-12-10')), ['Alpha: controllo generale in ritardo dal 10 dic.']);
  });

  it('no line shows the name a procedure has in the code', () => {
    const labels = readFileSync(new URL('../web/src/summary-words.ts', import.meta.url), 'utf8');
    const kinds = [...new Set([...labels.matchAll(/^\s+'(audit:[^']+)',$/gm)].flatMap((m) => m[1]!.split('|')))]
      .map((pair) => pair.split(':')[0]!)
      .filter((kind) => kind.includes('-'));
    assert.ok(kinds.length > 10);
    for (const kind of kinds)
      for (const language of ['en', 'it'] as const)
        for (const line of said(language, project('alpha', { kind, next: '2026-12-22' })))
          assert.ok(!line.includes(kind), line);
  });

  it('is said once for all projects, under a heading that does not claim that nothing moves', async () => {
    const ledger = new StallLedger(new DatabaseSync(':memory:'));
    const notes: string[] = [];
    const scan = async () =>
      scanStalls(input(project('alpha', late(14, '2026-12-24')), project('beta', late(2, '2026-12-22'))));
    const check = (at: Date) =>
      checkStalls({
        ledger,
        scan,
        notify: async (m: string) => void notes.push(m),
        language: 'en',
        timeZone: 'Europe/Rome',
        now: at,
      });
    await check(now);
    await check(new Date(now.getTime() + 31 * 60_000));
    assert.deepEqual(notes, [
      'Late:\n• 16 finished steps are not closed yet, the oldest since 22 Dec: Beta 2, Alpha 14.',
    ]);
    assert.deepEqual(
      stallsView(ledger, 'en', o).stalls.map((s) => s.line),
      ['16 finished steps are not closed yet, the oldest since 22 Dec: Beta 2, Alpha 14.'],
    );
  });
});
