// F-256-T78: a built step waits for its look at the running thing. Seven days is what it has; older is a finding of the
// project keeper, one for each such step. Invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { WorkGraphNode } from '../src/live-index.ts';
import { plainFinding } from '../src/keeper-day.ts';
import { LOOK_DAYS, lateLooks } from '../src/late-looks.ts';

const now = new Date('2030-01-20T10:00:00Z');
const step = (n: number, implementedOn: string | null, extra: Record<string, unknown> = {}) =>
  ({
    id: `alpha:B-001-T0${n}`,
    repo: 'alpha',
    kind: 'step',
    title: `Invented step ${n}`,
    state: 'available',
    claim: null,
    prs: [],
    block: null,
    category: 'code',
    status: 'implemented',
    implementedOn,
    ...extra,
  }) as unknown as WorkGraphNode;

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

  it('leaves out what a queue cannot look at: it waits for the owner, is his, or is a night run', () => {
    const r = lateLooks(
      [
        step(1, '2030-01-01', { block: { kind: 'owner', id: 'alpha:B-001-T09' } }),
        step(2, '2030-01-01', { category: 'owner-check' }),
        step(3, '2030-01-01', { category: 'night-run' }),
        step(5, '2030-01-01', { block: { kind: 'unknown', id: 'alpha:B-001-T10' } }),
      ],
      'alpha',
      now,
    );
    assert.deepEqual('found' in r && r.found.map((f) => f.subject), ['alpha:B-001-T05']);
  });

  it('a built step whose day is not known is no good reading; a late one beside it is still found', () => {
    assert.ok('unread' in lateLooks([step(1, null)], 'alpha', now));
    const r = lateLooks([step(1, null), step(2, '2030-01-01')], 'alpha', now);
    assert.deepEqual('found' in r && r.found.map((f) => f.subject), ['alpha:B-001-T02']);
  });

  it('a late step that a queue or an open pull request has is held: not gone, and no second job starts for it', () => {
    const r = lateLooks(
      [
        step(1, '2030-01-01'),
        step(2, '2030-01-01'),
        step(3, '2030-01-01', { prs: [{ number: 7, state: 'open', ci: null }] }),
      ],
      'alpha',
      now,
      new Set(['alpha:B-001-T02']),
    );
    assert.ok('found' in r);
    assert.deepEqual(
      r.found.map((f) => f.subject),
      ['alpha:B-001-T01'],
    );
    assert.deepEqual(r.held, ['alpha:B-001-T02', 'alpha:B-001-T03']);
  });

  it('is said in Italian too', () => {
    const r = lateLooks([step(1, '2030-01-01')], 'alpha', now);
    assert.ok('found' in r);
    const { what } = r.found[0]!;
    assert.match(what, /alpha:B-001-T01/, 'its job is told which step');
    assert.equal(plainFinding(what, 'en'), 'A built step waits for its look since 1 Jan 2030: "Invented step 1".');
    assert.equal(
      plainFinding(what, 'it'),
      'Un passo costruito aspetta di essere guardato dal 1 gen 2030: "Invented step 1".',
    );
    const [odd] = (
      lateLooks([step(1, '2030-01-01', { title: 'Is it green? Then go. (B-002)' })], 'alpha', now) as {
        found: { what: string }[];
      }
    ).found;
    assert.equal(
      plainFinding(odd!.what, 'it'),
      'Un passo costruito aspetta di essere guardato dal 1 gen 2030: "Is it green, Then go, (un passo)".',
    );
    assert.equal(plainFinding('See docs/audits/2030-01-05-full.md.', 'it'), 'See docs/audits/2030-01-05-full.md.');
  });

  it('leaves out a done step, a planned step, another project, and a record', () => {
    const r = lateLooks(
      [
        step(1, '2030-01-01', { state: 'done' }),
        step(2, '2030-01-01', { status: 'planned' }),
        step(3, '2030-01-01', { repo: 'beta' }),
        step(4, '2030-01-01', { kind: 'record' }),
      ],
      'alpha',
      now,
    );
    assert.deepEqual(r, { found: [] });
  });
});
