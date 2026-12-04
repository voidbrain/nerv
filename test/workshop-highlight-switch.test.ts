// F-164-T32: a switch chooses what hover and focus highlight (owner 2026-12-03, "record all"): Chain (what the step
// needs and what waits on it, at any depth; F-164-T19), Area (every step in the same project's area) or Record (the
// other steps of the same record). Neutral invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { highlightRoles, lineRole } from '../web/src/work-graph-layout.ts';

const n = (id: string, area: string, dependsOn: string[] = []) => ({
  id,
  repo: id.split(':')[0]!,
  parent: id.split(':')[1]!.slice(0, 5),
  area,
  dependsOn,
});
const NODES = [
  n('alpha:F-001-T01', 'core'),
  n('alpha:F-001-T02', 'docs', ['alpha:F-001-T01']),
  n('alpha:F-002-T01', 'core'),
  n('beta:F-001-T01', 'core'),
];

describe('F-164-T32 highlight', () => {
  it('chain: what the step needs and what waits on it', () => {
    assert.deepEqual(Object.fromEntries(highlightRoles(NODES, 'alpha:F-001-T02', 'chain')), {
      'alpha:F-001-T02': 'self',
      'alpha:F-001-T01': 'needs',
    });
  });

  it('area: the steps in the same project and area; record: the other steps of the same record', () => {
    assert.deepEqual(Object.fromEntries(highlightRoles(NODES, 'alpha:F-001-T01', 'area')), {
      'alpha:F-001-T01': 'self',
      'alpha:F-002-T01': 'same',
    });
    assert.deepEqual(Object.fromEntries(highlightRoles(NODES, 'alpha:F-001-T01', 'record')), {
      'alpha:F-001-T01': 'self',
      'alpha:F-001-T02': 'same',
    });
  });

  it('lights a dependency line between two highlighted steps of the same area or record', () => {
    const roles = highlightRoles(NODES, 'alpha:F-001-T01', 'record');
    assert.equal(
      lineRole({ kind: 'dependency', from: 'alpha:F-001-T01', to: 'alpha:F-001-T02' }, roles, 'alpha:F-001-T01'),
      'same',
    );
    assert.equal(
      lineRole({ kind: 'dependency', from: 'alpha:F-002-T01', to: 'beta:F-001-T01' }, roles, 'alpha:F-001-T01'),
      null,
    );
  });
});
