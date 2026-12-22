// B-444-T10 (review of #2335): a queue card the supervisor cancels because its grant is gone was logged as a reject by
// `api`, as if someone had declined it. Real Runtime, supervisor and nervous process (its approvals.decide schema
// included) on a throwaway home; no step runs. Invented queue only.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { it } from 'node:test';
import { databasePath } from '../src/config.ts';
import { Runtime } from '../src/runtime.ts';
import { OWNER_SOURCE, Store } from '../src/store.ts';

it('a cancelled orphan queue card is a reject by queue-supervisor', { timeout: 60_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-queue-card-cancel-'));
  writeFileSync(join(home, 'config.json'), JSON.stringify({ port: 4317, language: 'en', timeZone: 'Europe/Rome' }));
  const file = databasePath(home);
  const seed = new Store(file);
  seed.forecastSettings().save({ queues: 1 });
  const grants = seed.queues().grants;
  const until = new Date(Date.now() + 3_600_000).toISOString();
  const grant = grants.proposeStanding(1, { runner: 'claude', model: 'default', until, steps: null })!;
  const { approvalId } = seed.runAction(seed.ledger.openSortie(OWNER_SOURCE, 'Invented queue card', 'trusted'), {
    tool: 'queue.allow',
    args: { queue: 1, runner: 'claude', model: 'default', until, grant: grant.id },
    stage: 'production',
  });
  grants.endStanding(1, 'Pause');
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
