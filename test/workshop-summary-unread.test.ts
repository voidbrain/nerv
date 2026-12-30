// F-245-T09: the Summary never shows 0 for a project the live index could not read: with old rows it keeps its last
// good numbers with the unknown (?) mark and the reason; with no rows it says "cannot be read" ("non leggibile"),
// never 0. Neutral invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  procedureColumns,
  projectTableCells,
  readHealthAnswer,
  summaryRows,
  unreadCountCell,
  type ActivityState,
} from '../src/workshop-health.ts';
import { areaReadErrors, readSolutionAreasAnswer, unreadAreaRows } from '../src/workshop-areas.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import { messages } from '../web/src/i18n.ts';

const LONG_ERROR = 'git fetch timed out: ' + 'x'.repeat(250);

describe('F-245-T09 Summary never shows 0 for a project the live index could not read', () => {
  it('passes readError (max 200 characters) on project_health projects, with old rows or none', () => {
    const health = readHealthAnswer({
      version: 1,
      updated: [
        { repo: 'alpha', at: '2026-12-28T10:00:00Z', error: 'git fetch timed out' },
        { repo: 'beta', at: '2026-12-29T10:00:00Z', error: null },
        { repo: 'gamma', at: null, error: 'repository not found' },
        { repo: 'delta', at: null, error: LONG_ERROR },
      ],
      projects: [
        {
          repo: 'alpha',
          harnessVersion: '12.0.0',
          lastAudit: '2026-12-20',
          reviews: [{ kind: 'audit', last: '2026-12-20', days: 7, due: '2026-12-27', overdue: true }],
        },
        { repo: 'beta', harnessVersion: '12.0.0', lastAudit: '2026-12-28', reviews: [] },
      ],
    });
    const byRepo = new Map(health.projects.map((p) => [p.repo, p]));
    assert.equal(byRepo.get('alpha')?.readError, 'git fetch timed out');
    assert.equal('readError' in byRepo.get('beta')!, false);
    assert.equal(byRepo.get('gamma')?.readError, 'repository not found');
    assert.equal(byRepo.get('delta')?.readError?.length, 200);
    assert.equal(byRepo.get('delta')?.readError, LONG_ERROR.slice(0, 200));
  });

  it('keeps old numbers in summaryRows with readError, and uses null (never 0) without rows', () => {
    const health = readHealthAnswer({
      version: 1,
      updated: [
        { repo: 'alpha', at: '2026-12-28T10:00:00Z', error: 'git fetch timed out' },
        { repo: 'beta', at: '2026-12-29T10:00:00Z', error: null },
        { repo: 'gamma', at: null, error: 'repository not found' },
      ],
      projects: [
        {
          repo: 'alpha',
          harnessVersion: '12.0.0',
          lastAudit: '2026-12-20',
          reviews: [{ kind: 'audit', last: '2026-12-20', days: 7, due: '2026-12-27', overdue: false }],
        },
        { repo: 'beta', harnessVersion: null, lastAudit: null, reviews: [] },
      ],
    });
    const node = (id: string, state: string, ownerKind: string | null = null) =>
      ({ id, repo: id.split(':')[0], state, ownerKind }) as unknown as WorkGraphNode;
    const rows = summaryRows(
      health.projects,
      [{ repo: 'alpha', agentHours: 3.5, atLeast: true, unestimated: [], blocks: [], unblockOwnerHours: 0 }],
      [node('alpha:F-001-T01', 'available'), node('alpha:F-001-T02', 'locked', 'decision')],
      [
        { id: 'alpha', emoji: '🅰️', label: 'Alpha' },
        { id: 'beta', emoji: null, label: 'Beta' },
        { id: 'gamma', emoji: null, label: 'Gamma' },
      ],
    );
    const byRepo = new Map(rows.map((r) => [r.repo, r]));
    assert.deepEqual(
      [byRepo.get('alpha')!.openSteps, byRepo.get('alpha')!.ownerSteps, byRepo.get('alpha')!.agentHours],
      [2, 1, 3.5],
    );
    assert.equal(byRepo.get('alpha')!.readError, 'git fetch timed out');
    assert.deepEqual(
      [byRepo.get('gamma')!.openSteps, byRepo.get('gamma')!.ownerSteps, byRepo.get('gamma')!.agentHours],
      [null, null, null],
    );
    assert.equal(byRepo.get('gamma')!.readError, 'repository not found');
    assert.deepEqual(
      [byRepo.get('beta')!.openSteps, byRepo.get('beta')!.ownerSteps, byRepo.get('beta')!.agentHours],
      [0, 0, 0],
    );
  });

  for (const [lang, expected] of [
    ['en', { cannotRead: 'cannot be read', atLeast: 'at least' }],
    ['it', { cannotRead: 'non leggibile', atLeast: 'almeno' }],
  ] as const) {
    it(`marks old rows with ? and reason and says "${expected.cannotRead}" without rows (${lang})`, () => {
      const t = messages[lang];
      assert.equal(t.smCannotRead, expected.cannotRead);
      const health = readHealthAnswer({
        version: 1,
        updated: [
          { repo: 'alpha', at: '2026-12-28T10:00:00Z', error: 'git fetch timed out' },
          { repo: 'beta', at: '2026-12-29T10:00:00Z', error: null },
          { repo: 'gamma', at: null, error: 'repository not found' },
        ],
        projects: [
          {
            repo: 'alpha',
            harnessVersion: '12.0.0',
            lastAudit: '2026-12-20',
            reviews: [{ kind: 'audit', last: '2026-12-20', days: 7, due: '2026-12-27', overdue: false }],
          },
          { repo: 'beta', harnessVersion: null, lastAudit: null, reviews: [] },
        ],
      });
      const node = (id: string, state: string, ownerKind: string | null = null) =>
        ({ id, repo: id.split(':')[0], state, ownerKind }) as unknown as WorkGraphNode;
      const rows = summaryRows(
        health.projects,
        [{ repo: 'alpha', agentHours: 3.5, atLeast: true, unestimated: [], blocks: [], unblockOwnerHours: 0 }],
        [node('alpha:F-001-T01', 'available'), node('alpha:F-001-T02', 'locked', 'decision')],
        [],
      );
      const cols = procedureColumns(rows);
      const fmt = {
        day: (iso: string) => iso,
        stateText: (state: ActivityState, last: string | null) => last ?? state,
      };
      const alpha = projectTableCells(
        rows.find((r) => r.repo === 'alpha')!,
        cols,
        t,
        fmt,
      );
      const beta = projectTableCells(
        rows.find((r) => r.repo === 'beta')!,
        cols,
        t,
        fmt,
      );
      const gamma = projectTableCells(
        rows.find((r) => r.repo === 'gamma')!,
        cols,
        t,
        fmt,
      );

      // Alpha: old rows kept with the unknown (?) mark and the reason.
      assert.deepEqual(alpha['open'], {
        kind: 'text',
        label: '2',
        marks: [{ glyph: '?', name: `${expected.cannotRead}: git fetch timed out` }],
      });
      assert.deepEqual(alpha['yours'], {
        kind: 'text',
        label: '1',
        marks: [{ glyph: '?', name: `${expected.cannotRead}: git fetch timed out` }],
      });
      assert.deepEqual(alpha['runway'], {
        kind: 'text',
        label: `${expected.atLeast} 3.5 h`,
        marks: [{ glyph: '?', name: `${expected.cannotRead}: git fetch timed out` }],
      });

      // Gamma: no rows at all -> says "cannot be read" / "non leggibile" with reason, never 0.
      assert.deepEqual(gamma['open'], { kind: 'text', label: expected.cannotRead, hint: 'repository not found' });
      assert.deepEqual(gamma['yours'], { kind: 'text', label: expected.cannotRead, hint: 'repository not found' });
      assert.deepEqual(gamma['runway'], { kind: 'text', label: expected.cannotRead, hint: 'repository not found' });
      assert.deepEqual(gamma['harness'], {
        kind: 'mark',
        state: 'unknown',
        label: `${expected.cannotRead}: repository not found`,
        hint: `${expected.cannotRead}: repository not found`,
      });
      assert.deepEqual(gamma['p:audit'], {
        kind: 'mark',
        state: 'unknown',
        label: `${expected.cannotRead}: repository not found`,
        hint: `${expected.cannotRead}: repository not found`,
      });

      // Beta: healthy project with no open steps still reads 0 and 0 h.
      assert.equal(beta['open'], '0');
      assert.equal(beta['yours'], '0');
      assert.equal(beta['runway'], '0 h');
    });
  }

  it('passes readError (max 200 chars) through solution_areas, with old rows and with none', () => {
    const view = readSolutionAreasAnswer({
      items: [
        {
          rank: 1,
          ref: 'alpha:core',
          repo: 'alpha',
          id: 'core',
          known: true,
          title: 'Core',
          done: 1,
          open: 2,
          hoursLeft: 4.5,
        },
        {
          rank: 2,
          ref: 'beta:docs',
          repo: 'beta',
          id: 'docs',
          known: true,
          title: 'Docs',
          done: 0,
          open: 1,
          hoursLeft: 1,
        },
      ],
      problems: [],
      updated: [
        { repo: 'alpha', at: '2026-12-28T10:00:00Z', error: 'git fetch timed out' },
        { repo: 'beta', at: '2026-12-29T10:00:00Z', error: null },
        { repo: 'gamma', at: null, error: 'repository not found' },
        { repo: 'delta', at: null, error: LONG_ERROR },
      ],
    });
    assert.equal(view.areas[0]!.readError, 'git fetch timed out');
    assert.equal('readError' in view.areas[1]!, false);
    assert.deepEqual(view.readErrors, {
      alpha: 'git fetch timed out',
      gamma: 'repository not found',
      delta: LONG_ERROR.slice(0, 200),
    });

    const ready = { state: 'ready' as const, ...view };
    assert.equal(areaReadErrors(ready).get('alpha'), 'git fetch timed out');
    assert.deepEqual(unreadCountCell('4.5 h', areaReadErrors(ready).get('alpha'), messages.en.smCannotRead), {
      kind: 'text',
      label: '4.5 h',
      marks: [{ glyph: '?', name: 'cannot be read: git fetch timed out' }],
    });
    assert.deepEqual(unreadCountCell('4.5 h', areaReadErrors(ready).get('alpha'), messages.it.smCannotRead), {
      kind: 'text',
      label: '4.5 h',
      marks: [{ glyph: '?', name: 'non leggibile: git fetch timed out' }],
    });

    const unread = unreadAreaRows(ready, (repo) => repo.toUpperCase(), messages.en.smCannotRead);
    assert.deepEqual(
      unread.map((r) => [r.id, r.cells['project'], r.cells['hours']]),
      [
        ['unread:gamma', 'GAMMA', { kind: 'text', label: 'cannot be read', hint: 'repository not found' }],
        ['unread:delta', 'DELTA', { kind: 'text', label: 'cannot be read', hint: LONG_ERROR.slice(0, 200) }],
      ],
    );
  });
});
