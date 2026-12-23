// F-181-T50: the train head's CI jobs meter (🧱 Bricks bx-meter segments, bricks:F-033-T40) says "N/M done" then
// "running: <job>" or "failed: <job>", in English and Italian. Read from the real bundles.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { messages } from '../web/src/i18n.ts';

it('words the train jobs meter in English and Italian, with the placeholders bx-river fills', () => {
  assert.equal(messages.en.rvJobsDone, '{done}/{total} done');
  assert.equal(messages.en.rvJobsRunning, 'running: {job}');
  assert.equal(messages.en.rvJobsFailed, 'failed: {job}');
  assert.equal(messages.it.rvJobsDone, '{done}/{total} fatti');
  assert.equal(messages.it.rvJobsRunning, 'in corso: {job}');
  assert.equal(messages.it.rvJobsFailed, 'fallito: {job}');
});
