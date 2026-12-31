// F-256-T78: a built step waits for its look at the running thing. Seven days is what it has; older is a finding of the
// project keeper, one for each such step. Invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { LOOK_DAYS, lateLooks } from '../src/late-looks.ts';

const now = new Date('2030-01-20T10:00:00Z');
const step = (n: number, implementedOn: string | null, extra: Record<string, unknown> = {}) => ({
  id: `alpha:B-001-T0${n}`,
  repo: 'alpha',
  kind: 'step' as const,
  title: `Invented step ${n}`,
  state: 'available',
  status: 'implemented',
  implementedOn,
  ...extra,
});

describe('F-256-T78 late looks', () => {
  it('has seven days', () => assert.equal(LOOK_DAYS, 7));

  it('a look of eight days is a finding, one of six is not', () => {
    const r = lateLooks([step(1, '2030-01-12'), step(2, '2030-01-14')], 'alpha', now);
    assert.ok('found' in r);
    assert.deepEqual(
      r.found.map((f) => f.subject),
      ['alpha:B-001-T01'],
    );
    assert.equal(r.found[0]!.since, '2030-01-19T00:00:00.000Z');
  });

  it('leaves out a done step, a planned step, another project, a record and a step with no day', () => {
    const r = lateLooks(
      [
        step(1, '2030-01-01', { state: 'done' }),
        step(2, '2030-01-01', { status: 'planned' }),
        step(3, '2030-01-01', { repo: 'beta' }),
        step(4, '2030-01-01', { kind: 'record' }),
        step(5, null),
      ],
      'alpha',
      now,
    );
    assert.deepEqual(r, { found: [] });
  });
});
