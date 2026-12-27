// B-405-T03: the old page's LIVE line on /full under Eva: this base, the others, the recent sorties, the last read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { liveLine } from '../src/live-line.ts';

const base = (over: object) => ({ baseId: 'B1', name: 'One', status: 'enrolled', online: true, ...over });
const read = new Date(2026, 11, 27, 9, 5, 7).getTime();

test('B-405-T03: the LIVE line says this base, the others with their state, the sorties and the last read', () => {
  const bases = [
    base({ self: true }),
    base({ baseId: 'B2', name: 'Two' }),
    base({ baseId: 'B3', name: 'Three', health: { state: 'degraded' } }),
    base({ baseId: 'B4', name: 'Four', online: false }),
    base({ baseId: 'B5', name: 'Five', status: 'revoked' }),
  ];
  assert.deepEqual(liveLine({ bases, recent: 20, read, problem: null }, 'en'), {
    head: 'LIVE · B1 · One',
    text: 'Kaji line: Two online, Three degraded, Four offline · 20 recent sorties · refreshed 09:05:07',
  });
  assert.deepEqual(liveLine({ bases: null, recent: 1, read: null, problem: null }, 'en'), {
    head: 'LIVE · this base',
    text: '1 recent sortie',
  });
  assert.equal(
    liveLine({ bases: [base({ self: true })], recent: 1, read: null, problem: null }, 'en').text,
    'no other base on the Kaji line · 1 recent sortie',
    'only a list that was read says that there is no other base',
  );
  assert.deepEqual(liveLine({ bases, recent: 2, read, problem: null }, 'it'), {
    head: 'LIVE · B1 · One',
    text: 'linea Kaji: Two in linea, Three degradata, Four fuori linea · 2 sortite recenti · letta 09:05:07',
  });
});

test('B-405-T03: a read that failed says which way, and that the last data stay', () => {
  const at = { bases: [], recent: 2, read };
  assert.deepEqual(liveLine({ ...at, problem: { kind: 'offline' } }, 'en'), {
    head: 'LIVE · SERVICE UNREACHABLE',
    text: 'Showing the last available data, read 09:05:07; retrying automatically.',
  });
  assert.deepEqual(liveLine({ ...at, problem: { kind: 'server', message: 'Busy.' } }, 'en'), {
    head: 'LIVE · REFRESH DELAYED',
    text: 'Busy. Showing the last available data, read 09:05:07; retrying automatically.',
  });
  assert.equal(liveLine({ ...at, problem: { kind: 'offline' } }, 'it').head, 'LIVE · SERVIZIO NON RAGGIUNTO');
});
