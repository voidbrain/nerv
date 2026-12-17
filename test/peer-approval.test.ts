import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { execute } from '../src/executors.ts';
import { mintPeerApproval, peerApprovalHash, PEER_APPROVAL_MS, type PeerApproval } from '../src/peer-approval.ts';
import { validateParams } from '../src/rpc.ts';
import { OWNER_SOURCE, Store } from '../src/store.ts';

// F-121-T09: the owner approves a kaji.run card on the main base once; the slicing base takes that approval in place of
// its own printer.start card only for exactly that action, once, before it expires, from a base in prints.accept.
// Invented bases, paths and ids only; no printer, no network.

const PRINT = { gcode3mfPath: '/neutral/parts/foot-left.gcode.3mf', material: 'PLA' };

function withBases(work: (main: Store, slicer: Store, slicerHome: string) => void | Promise<void>): Promise<void> {
  const mainHome = mkdtempSync(join(tmpdir(), 'nerv-peer-approval-main-'));
  const slicerHome = mkdtempSync(join(tmpdir(), 'nerv-peer-approval-slicer-'));
  writeFileSync(join(mainHome, 'config.json'), JSON.stringify({ base: { id: 'NERV-01', name: 'Main' } }));
  writeFileSync(
    join(slicerHome, 'config.json'),
    JSON.stringify({ base: { id: 'NERV-02', name: 'Slicer' }, prints: { accept: ['NERV-01'] } }),
  );
  const main = new Store(join(mainHome, 'nerv.sqlite'), undefined, { home: mainHome });
  const slicer = new Store(join(slicerHome, 'nerv.sqlite'), undefined, { home: slicerHome });
  // The authority check reads enrolled bases from the Kaji registry; these tests are about the approval, not enrollment.
  (
    slicer as unknown as { sortiesController: { assertWorkerAuthority: () => void } }
  ).sortiesController.assertWorkerAuthority = () => {};
  return Promise.resolve(work(main, slicer, slicerHome)).finally(() => {
    main.close();
    slicer.close();
    rmSync(mainHome, { recursive: true, force: true });
    rmSync(slicerHome, { recursive: true, force: true });
  });
}

/** The main base runs the kaji.run the owner approved (or not) and hands back what its outbox sends. */
function approvedKajiRun(main: Store, args: Record<string, unknown>, ownerApproved = true, tool = 'printer.start') {
  const sortie = main.ledger.openSortie(OWNER_SOURCE, 'stampa il foot sx di Smoke', 'trusted');
  execute(main, 'kaji.run', { base: 'NERV-02', tool, args }, { sortieId: sortie, ownerApproved });
  const item = main.outbox().at(-1)!;
  return item;
}

/** The slicing base receives one item from `owner` and runs it through its gate, as runFromPeer does. */
async function receive(
  slicer: Store,
  owner: string,
  tool: string,
  args: Record<string, unknown>,
  approval: PeerApproval | undefined,
) {
  const session = randomUUID();
  const { epoch } = slicer.workerJobs.open(owner, session);
  const claim = slicer.workerJobs.claim(
    owner,
    { id: randomUUID(), request: tool, tool, args },
    { session, epoch, expires: Date.now() + 60_000 },
  );
  assert.equal(claim.state, 'claimed');
  const sortie = slicer.ledger.openSortie(OWNER_SOURCE, `From ${owner}: ${tool}`, 'trusted');
  const out = slicer.runAction(
    sortie,
    { tool, stage: 'production', args },
    claim.lease!,
    undefined,
    undefined,
    approval,
  );
  const settled = out.pending ? { ...out, ...(await out.pending) } : out;
  const card = slicer.db.prepare('SELECT decision,source FROM approvals WHERE id=?').get(settled.approvalId ?? '') as
    { decision: string | null; source: string | null } | undefined;
  const delivered = !!slicer.db
    .prepare('SELECT 1 FROM approval_deliveries WHERE approval_id=?')
    .get(settled.approvalId ?? '');
  return { out: settled, card, delivered };
}

const ownCard = (r: Awaited<ReturnType<typeof receive>>) => {
  assert.ok(r.out.approvalId, 'the slicing base raised its own card');
  assert.equal(r.card?.decision, null, 'its own card waits for the owner');
  assert.equal(r.delivered, true, 'and reaches the owner');
};

describe('F-121-T09: one approval covers printer.start on the slicing base', () => {
  it('the main base sends an approval only with an owner-approved kaji.run for printer.start', async () => {
    await withBases((main) => {
      const approved = approvedKajiRun(main, PRINT);
      assert.ok(approved.approval, 'an owner-approved print carries its approval');
      assert.equal(approved.approval!.hash, peerApprovalHash('NERV-02', 'printer.start', PRINT));
      assert.ok(approved.approval!.expires <= Date.now() + PEER_APPROVAL_MS);
      assert.equal(approvedKajiRun(main, PRINT, false).approval, undefined, 'no owner approval, no token');
      assert.equal(
        approvedKajiRun(main, { list: 'neutral' }, true, 'reminders.list').approval,
        undefined,
        'another tool carries none',
      );
    });
  });

  it('accepted once: the print starts without a second card, logged as approved by kaji:NERV-01', async () => {
    await withBases(async (main, slicer) => {
      const item = approvedKajiRun(main, PRINT);
      const r = await receive(slicer, 'NERV-01', item.tool, item.args, item.approval);
      assert.equal(r.out.outcome, 'grant');
      assert.equal(r.card?.decision, 'approve');
      assert.equal(r.card?.source, 'kaji:NERV-01');
      assert.equal(r.delivered, false, 'no card reached the owner on the slicing base');
      const events = slicer.events(r.out.sortieId).map((e) => e.kind);
      assert.ok(events.includes('approval.approve'), 'the ledger keeps the approval');
    });
  });

  it('a replayed approval is refused: the second print asks on the slicing base', async () => {
    await withBases(async (main, slicer) => {
      const item = approvedKajiRun(main, PRINT);
      assert.equal((await receive(slicer, 'NERV-01', item.tool, item.args, item.approval)).card?.decision, 'approve');
      ownCard(await receive(slicer, 'NERV-01', item.tool, item.args, item.approval));
    });
  });

  it('changed arguments are refused', async () => {
    await withBases(async (main, slicer) => {
      const item = approvedKajiRun(main, PRINT);
      ownCard(await receive(slicer, 'NERV-01', 'printer.start', { ...PRINT, material: 'TPU' }, item.approval));
    });
  });

  it('an expired approval is refused', async () => {
    await withBases(async (_main, slicer) => {
      const stale = mintPeerApproval('NERV-02', 'printer.start', PRINT, Date.now() - PEER_APPROVAL_MS - 1000)!;
      ownCard(await receive(slicer, 'NERV-01', 'printer.start', PRINT, stale));
    });
  });

  it('a sender not in prints.accept is refused', async () => {
    await withBases(async (_main, slicer) => {
      const token = mintPeerApproval('NERV-02', 'printer.start', PRINT)!;
      ownCard(await receive(slicer, 'NERV-03', 'printer.start', PRINT, token));
    });
  });

  it('another tool is refused, even with a well-formed approval for it', async () => {
    await withBases(async (_main, slicer) => {
      const args = { to: 'someone@example.test', subject: 'Neutral', body: 'Neutral.' };
      const forged: PeerApproval = {
        token: randomBytes(16).toString('hex'),
        hash: peerApprovalHash('NERV-02', 'gmail.send', args),
        expires: Date.now() + 60_000,
      };
      ownCard(await receive(slicer, 'NERV-01', 'gmail.send', args, forged));
    });
  });

  it('the approval passes the worker line and the gate call schemas it crosses', () => {
    const approval = mintPeerApproval('NERV-02', 'printer.start', PRINT)!;
    const key = 'A'.repeat(44);
    validateParams('worker.claim', {
      owner: 'NERV-01',
      ownerKey: key,
      key,
      item: { id: randomUUID(), sequence: 1, request: 'printer.start', tool: 'printer.start', args: PRINT, approval },
      context: { session: randomUUID(), epoch: 1, expires: Date.now() + 60_000 },
    });
    validateParams('actions.act', {
      sortieId: 'neutral-sortie',
      tool: 'printer.start',
      args: PRINT,
      stage: 'production',
      peerApproval: approval,
    });
  });
});
