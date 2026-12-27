// F-268-T04: a queue card from before the owner's Save was the approval still waits when NERV updates: it is declined at
// the first pass. B-444-T10: under the supervisor's own name, not as if the owner had declined it. Real Runtime,
// supervisor and nervous process on a throwaway home; no step runs. Invented queue only.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { it } from 'node:test';
import { databasePath } from '../src/config.ts';
import { Runtime } from '../src/runtime.ts';
import { OWNER_SOURCE, Store } from '../src/store.ts';

it('a queue card from before the update is a reject by queue-supervisor', { timeout: 60_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-queue-card-cancel-'));
  writeFileSync(join(home, 'config.json'), JSON.stringify({ port: 4317, language: 'en', timeZone: 'Europe/Rome' }));
  const file = databasePath(home);
  const seed = new Store(file);
  seed.forecastSettings().save({ queues: 1 });
  const { approvalId } = seed.ledger.propose(seed.ledger.openSortie(OWNER_SOURCE, 'Invented queue card', 'trusted'), {
    tool: 'queue.start_batch',
    args: { queue: 1, runner: 'claude', model: 'default' },
    stage: 'production',
  });
  // As the version before wrote it: this one no longer knows the tool.
  seed.db.prepare("UPDATE actions SET tool = 'queue.allow'").run();
  seed.db.prepare("UPDATE approvals SET card = json_set(card, '$.tool', 'queue.allow')").run();
  seed.close();
  const runtime = new Runtime(file, undefined, home, { openPrs: () => ({ open: 0 }) });
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    await runtime.ready();
    runtime.startQueueSupervisor(100);
    const read = () => ({ ...db.prepare('SELECT decision, source FROM approvals WHERE id = ?').get(approvalId!) });
    for (const end = Date.now() + 20_000; read().decision === null && Date.now() < end;)
      await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(read(), { decision: 'reject', source: 'queue-supervisor' });
    const event = db
      .prepare(
        "SELECT payload FROM events WHERE kind = 'approval.reject' AND json_extract(payload, '$.approvalId') = ?",
      )
      .get(approvalId!) as { payload: string };
    assert.equal(JSON.parse(event.payload).source, 'queue-supervisor');
  } finally {
    db.close();
    await runtime.close();
    rmSync(home, { recursive: true, force: true });
  }
});
