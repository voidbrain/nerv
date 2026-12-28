// B-585-T08 (owner 2026-12-28): a print approved on its card is left for the coordinator, which reads the part and
// slices it; NERV may stop in between. All data here is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { askWords } from '../src/home-view.ts';
import { card } from '../src/telegram.ts';
import { fingerprint } from '../src/mcp.ts';
import { needCards } from '../src/needs-view.ts';
import { Store } from '../src/store.ts';

const PHRASE = 'stampa la pinna e le antenne di Smoke';
const grants = [
  ['fpvbuddy', 'get_drone'],
  ['blueprints', 'blueprint_lookup'],
  ['blueprints', 'part_file'],
].map(([server, tool]) => ({ server, tool, effect: 'read', eva: '00', fingerprint: fingerprint({ name: tool! }) }));

function withHome(run: (open: () => Store) => void): void {
  const home = mkdtempSync(join(tmpdir(), 'nerv-approved-print-'));
  const mcp = ['fpvbuddy', 'blueprints'].map((id) => ({ id, url: 'http://127.0.0.1:9/mcp' }));
  writeFileSync(join(home, 'config.json'), JSON.stringify({ tools: { mcp, grants } }));
  let store: Store | undefined;
  try {
    run(() => {
      store?.close();
      return (store = new Store(join(home, 'nerv.sqlite'), undefined, { home }));
    });
  } finally {
    store?.close();
    rmSync(home, { recursive: true, force: true });
  }
}
/** A chat request that waits on the card of its print. */
function waiting(store: Store) {
  const sortie = store.ledger.openSortie('misato', PHRASE, 'trusted');
  store.ledger.note(sortie, 'misato.request', { text: PHRASE });
  store.ledger.intake(sortie, 'tool:gmail.read', 'tainted');
  const asked = store.runAction(sortie, { tool: 'fleet.print', args: { phrase: PHRASE }, stage: 'production' });
  assert.equal(asked.outcome, 'approval');
  store.ledger.note(sortie, 'misato.waiting', { approvalIds: [asked.approvalId!] });
  return { sortie, id: asked.approvalId!, actionId: asked.actionId };
}

test('B-585-T08: an approved print stays open for the coordinator, with the approved words, and its request waits for it', () =>
  withHome((open) => {
    const store = open();
    const { sortie, id, actionId } = waiting(store);
    const { result } = store.decide(id, 'approve', 'telegram', { leavePrint: true });
    assert.equal((result as { blueprint?: { phrase?: string } }).blueprint?.phrase, PHRASE);
    assert.deepEqual(store.ledger.resumable(), [], 'not before the print has its end');
    assert.equal(store.decide(id, 'approve', 'telegram', { leavePrint: true }).result, undefined, 'only once');
    store.finishedExternal(sortie, actionId, 'fleet.print', { text: '{"handled":true,"sliced":false,"reply":"No."}' });
    assert.deepEqual(store.ledger.resumable(), [sortie]);
  }));

test('B-585-T08: NERV stops while an approved print is prepared: the next start says that it does not know, and slices nothing', () =>
  withHome((open) => {
    const first = open();
    const { sortie, id } = waiting(first);
    first.decide(id, 'approve', 'telegram', { leavePrint: true });
    const store = open();
    store.expire();
    const claim = store.claimResume(sortie)!;
    assert.match(claim.decisions[0]!.error ?? '', /fleet\.print/);
    assert.equal(store.decide(id, 'approve', 'telegram', { leavePrint: true }).result, undefined);
  }));

test('B-585-T09: a print approved right after the start, while it is sliced, is not told as unknown by the first look', () =>
  withHome((open) => {
    const store = open();
    const { sortie, id, actionId } = waiting(store);
    store.decide(id, 'approve', 'telegram', { leavePrint: true });
    store.expire();
    assert.deepEqual(store.ledger.resumable(), [], 'still being sliced');
    store.finishedExternal(sortie, actionId, 'fleet.print', { text: '{"handled":true,"sliced":false,"reply":"No."}' });
    const claim = store.claimResume(sortie)!;
    assert.doesNotMatch(claim.decisions[0]!.error ?? '', /does not know|non sa/);
  }));

test('B-585-T08: the card says what will be sliced, and that the printer waits for its own card', () =>
  withHome((open) => {
    const store = open();
    waiting(store);
    const [approval] = store.approvals(5);
    const seen = card(approval!).text;
    assert.ok(seen.includes(`Will be sliced: ${PHRASE}`), seen);
    assert.match(seen, /printer does not start/);
    const row = { ...approval!.card, id: approval!.id, expires: approval!.expires } as never;
    const home = askWords(row, 'it').fields.map((f) => f.value);
    assert.equal(home.filter((text) => text.includes(PHRASE)).length, 1, 'said once');
    assert.ok(home[0]!.startsWith(`Verrà preparato: ${PHRASE}`), home[0]);
    assert.ok(JSON.stringify(needCards([row], [], 'en')).includes(`Will be sliced: ${PHRASE}`));
  }));
