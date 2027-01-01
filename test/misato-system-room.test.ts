import { test } from 'node:test';
import assert from 'node:assert/strict';
import { builtinTools, toolDocs } from '../src/executors.ts';
import { misatoAsk, type Step } from '../src/misato.ts';
import { WORKER_MAX_INFER_SYSTEM_BYTES } from '../src/model.ts';
import { MAX_FREE_SUBJECT_READS, TOOL_SUBJECT_SUMMARIES, compactToolCatalogue } from '../src/tool-index.ts';

const HEADROOM_BYTES = 2048;
const read = (subject: string): Step => ({ tool: 'tools.read', args: { subject }, outcome: 'grant' }) as Step;
const systemBytes = (history: Step[], language: 'it' | 'en') => {
  const { tools, index } = compactToolCatalogue(toolDocs, history);
  const ask = misatoAsk(
    {
      request: 'Ricordami di annaffiare le piante domani alle 9.',
      history,
      tools,
      subjects: index,
      now: '2031-01-01T10:00:00Z',
      timeZone: 'Europe/Rome',
      language,
    },
    'local',
  );
  return { text: ask.system ?? '', bytes: Buffer.byteLength(ask.system ?? '') };
};

test('B-341: Misato gets every tool grouped by subject and keeps 2 KB of room under the placement probe limit', () => {
  const limit = WORKER_MAX_INFER_SYSTEM_BYTES - HEADROOM_BYTES;
  const subjects = Object.keys(TOOL_SUBJECT_SUMMARIES);
  assert.equal(MAX_FREE_SUBJECT_READS, 2, 'the worst case below reads two subjects in full');
  for (const language of ['it', 'en'] as const) {
    const index = systemBytes([], language);
    // kaji.run's tools come from live offers; lane.approve's card is made only by `nerv lane propose` (F-223-T03), and
    // queue.start_batch is the queue supervisor's alone (F-185-T04), queue.set and queue.go_on the owner's own press (F-268); every other built-in
    // tool is listed, except the episode tools, which wait for room (B-443-T02, offered in B-443-T03), and
    // coding.install_package, which only a coding job's package request proposes (F-228-T05), and
    // the printer.status, printer.pause and printer.resume tools, which NERV runs itself for the owner's own words
    // (F-087-T11, F-087-T16).
    const unlisted = [
      'kaji.run',
      'lane.approve',
      'queue.start_batch',
      'queue.set',
      'queue.go_on',
      'policy.lower_sync', // F-110-T08: only the threshold setting proposes it
      'memory.forget_episode',
      'memory.restore_episode',
      'coding.install_package',
      'printer.status',
      'printer.pause',
      'printer.resume',
    ];
    for (const tool of builtinTools.filter((t) => !unlisted.includes(t.name)))
      assert.ok(index.text.includes(tool.name), `${tool.name} is listed (${language})`);
    assert.ok(index.bytes <= limit, `index only: ${index.bytes} bytes (${language})`);
    for (const a of subjects)
      for (const b of subjects.filter((s) => s > a)) {
        const { bytes } = systemBytes([read(a), read(b)], language);
        assert.ok(bytes <= limit, `${a} and ${b} read in full: ${bytes} of ${limit} bytes (${language})`);
      }
  }
});
