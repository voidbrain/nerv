// B-405: the "while you were away" line as parts, so the Eva look can colour its numbers as the old page did, and the
// same line as plain text. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { awayDebrief } from '../src/away-view.ts';
import type { SortieRow } from '../src/dashboard-view.ts';

const ended = (realId: string, status: SortieRow['status']) =>
  ({ id: 'S-' + realId, realId, title: 'Neutral', status, ended: 10 }) as SortieRow;

test('B-405: the Debrief names the tone of each number and still reads as one line', () => {
  const sorties = [ended('a', 'done'), ended('b', 'done'), ended('c', 'failed'), ended('d', 'stood-down')];
  const { parts } = awayDebrief(sorties, 0, 3, new Map(), 'en');
  assert.equal(
    parts.map((p) => p.text).join(''),
    'Since your last visit: 2 done, 1 failed, 1 stopped, and Pen Pen delivered 3 reminders.',
  );
  assert.deepEqual(
    parts.filter((p) => p.tone).map((p) => [p.tone, p.text]),
    [
      ['ok', '2'],
      ['danger', '1'],
      ['warn', '1'],
      ['plain', '3'],
    ],
  );
  assert.equal(
    awayDebrief(sorties, 0, 3, new Map(), 'it')
      .parts.map((p) => p.text)
      .join(''),
    'Dalla tua ultima visita: 2 fatte, 1 fallite, 1 fermate, e Pen Pen ha consegnato 3 promemoria.',
  );
});
