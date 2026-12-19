import { test } from 'node:test';
import assert from 'node:assert/strict';
import { remoteOutcomeText } from '../src/runtime-api.ts';

test('B-094: a refusal whose reason already ends a sentence gets one full stop', () => {
  assert.equal(
    remoteOutcomeText('NERV-03', 'reminders.add', {
      outcome: 'reject',
      reason: 'Cancelled before dispatch; nothing was sent.',
    }),
    'NERV-03 refused reminders.add: Cancelled before dispatch; nothing was sent.',
  );
  assert.equal(
    remoteOutcomeText('NERV-03', 'reminders.add', { outcome: 'reject', reason: 'busy' }),
    'NERV-03 refused reminders.add: busy.',
  );
});

test('F-121-T08: an action that failed after the owner approved its card names its error, not a refusal', () => {
  // The shape a worker job finishes with when the approved action failed (store-sorties decide).
  assert.equal(
    remoteOutcomeText('Tabgha', 'printer.start', {
      outcome: 'reject',
      decision: 'approve',
      error: 'The file was not sliced for the A1: nothing was sent.',
    }),
    'Tabgha could not run printer.start: The file was not sliced for the A1: nothing was sent.',
  );
  assert.equal(
    remoteOutcomeText('Tabgha', 'printer.start', { outcome: 'reject', decision: 'reject' }),
    'Tabgha refused printer.start: its gate said no.',
  );
});

test('B-094: a reply after kaji.run carries the results already recorded, and keeps its words when none arrived', async () => {
  const { withRemoteResults } = await import('../src/runtime-api.ts');
  assert.equal(withRemoteResults('Sent to Tabgha; the result follows.', []), 'Sent to Tabgha; the result follows.');
  assert.equal(
    withRemoteResults('Sent to Tabgha.', ['Tabgha ran reminders.add (“Stretch”).']),
    'Sent to Tabgha.\n\nTabgha ran reminders.add (“Stretch”).',
  );
  // B-456-T02 changed this requirement: a refused result leads, and the reply's "Sent." claim is dropped.
  assert.equal(
    withRemoteResults('Sent.', ['NERV-03 refused reminders.add: busy.', 'NERV-02 may have run x.']),
    'It did not succeed:\nNERV-03 refused reminders.add: busy.\nNERV-02 may have run x.',
  );
});

// B-456-T02: sortie S-CF2B: Misato wrote "Il lavoro è già stato inviato alla stampante su NERV-02 ed è in coda" above
// the failure line. A failed result leads the reply in the request's language, and a claim that it was sent goes.
const S_CF2B =
  'NERV-02 could not run printer.start: The device at 192.168.0.50 is not printer 00M00A000000000: nothing was sent.';

test('B-456-T02: a failed remote result leads the reply and drops the claim that the job was sent (Italian)', async () => {
  const { withRemoteResults } = await import('../src/runtime-api.ts');
  const reply = withRemoteResults(
    'Il lavoro è già stato inviato alla stampante su NERV-02 ed è in coda.',
    [S_CF2B],
    'it',
  );
  assert.ok(reply.startsWith('Non è andato a buon fine'), reply);
  assert.match(reply, /nothing was sent/);
  assert.doesNotMatch(reply, /inviato alla stampante|in coda\./);
});

test('B-456-T02: a failed remote result leads the reply in English and drops "queued"', async () => {
  const { withRemoteResults } = await import('../src/runtime-api.ts');
  const reply = withRemoteResults('The job was sent to the printer on NERV-02 and is queued.', [S_CF2B], 'en');
  assert.ok(reply.startsWith('It did not succeed'), reply);
  assert.match(reply, /nothing was sent/);
  assert.doesNotMatch(reply, /is queued/);
});

test('B-456-T02: a failed remote result keeps a reply that claims nothing, below the failure', async () => {
  const { withRemoteResults } = await import('../src/runtime-api.ts');
  const reply = withRemoteResults('Ho chiesto a NERV-02 di avviare la stampa.', [S_CF2B], 'it');
  assert.ok(reply.startsWith('Non è andato a buon fine'), reply);
  assert.ok(reply.endsWith('Ho chiesto a NERV-02 di avviare la stampa.'), reply);
});
