import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { execute } from '../src/executors.ts';
import type { RunItem } from '../src/kaji-link.ts';
import {
  mintPeerApproval,
  peerApprovalHash,
  PEER_APPROVAL_FEATURE,
  PEER_APPROVAL_MS,
  PEER_APPROVED_TOOLS,
  type PeerApproval,
} from '../src/peer-approval.ts';
import { writePrinterAccessCode } from '../src/printer-lan.ts';
import { RuntimePeers, type RuntimePeersHost } from '../src/runtime-peers.ts';
import { validateParams } from '../src/rpc.ts';
import { OWNER_SOURCE, Store } from '../src/store.ts';
import { slicedPlate } from './fixtures/print-meshes.ts';

// F-121-T09: the owner approves a kaji.run card on the main base once; the slicing base takes that approval in place of
// its own printer.start card only for exactly that action, once, before it expires, from a base in prints.accept.
// Invented bases, paths and ids only; no printer, no network.

// B-497-T03: the slicing base raises a card only for a file in its own prints-out; withBases writes this one there.
const PRINT = { gcode3mfPath: '/neutral/parts/foot-left.gcode.3mf', material: 'PLA' };
const OTHER = { ...PRINT };

/** The slicing base's store; the authority check reads enrolled bases from the Kaji registry, and these tests are about
 * the approval, not enrollment. */
function openSlicer(home: string): Store {
  const slicer = new Store(join(home, 'nerv.sqlite'), undefined, { home });
  (
    slicer as unknown as { sortiesController: { assertWorkerAuthority: () => void } }
  ).sortiesController.assertWorkerAuthority = () => {};
  return slicer;
}

function withBases(
  work: (main: Store, slicer: Store, slicerHome: string, reopen: () => Store) => void | Promise<void>,
  prints: Record<string, unknown> = {},
): Promise<void> {
  const mainHome = mkdtempSync(join(tmpdir(), 'nerv-peer-approval-main-'));
  const slicerHome = mkdtempSync(join(tmpdir(), 'nerv-peer-approval-slicer-'));
  writeFileSync(join(mainHome, 'config.json'), JSON.stringify({ base: { id: 'NERV-01', name: 'Main' } }));
  writeFileSync(
    join(slicerHome, 'config.json'),
    JSON.stringify({ base: { id: 'NERV-02', name: 'Slicer' }, prints: { accept: ['NERV-01'], ...prints } }),
  );
  mkdirSync(join(slicerHome, 'prints-out'));
  PRINT.gcode3mfPath = join(slicerHome, 'prints-out', 'foot-left.gcode.3mf');
  OTHER.gcode3mfPath = join(slicerHome, 'prints-out', 'foot-right.gcode.3mf');
  for (const { gcode3mfPath } of [PRINT, OTHER]) writeFileSync(gcode3mfPath, slicedPlate(['PLA']));
  const main = new Store(join(mainHome, 'nerv.sqlite'), undefined, { home: mainHome });
  let slicer = openSlicer(slicerHome);
  const reopen = () => {
    slicer.close();
    return (slicer = openSlicer(slicerHome));
  };
  return Promise.resolve(work(main, slicer, slicerHome, reopen)).finally(() => {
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
      ownCard(await receive(slicer, 'NERV-01', 'printer.start', OTHER, item.approval));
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

  it('F-087-T16: a resume runs only on the approval of the card NERV made; without one there is no card here', async () => {
    const args = { print: 'neutral.gcode.3mf', id: 'a'.repeat(32) };
    const good = mintPeerApproval('NERV-02', 'printer.resume', args)!;
    for (const [tool, given] of [
      ['printer.resume', undefined],
      ['printer.resume', { ...good, hash: peerApprovalHash('NERV-02', 'printer.resume', { ...args, print: 'x' }) }],
      ['printer.pause', undefined],
    ] as const)
      await withBases(async (_main, slicer) => {
        await assert.rejects(receive(slicer, 'NERV-01', tool, args, given), /only from the owner's own words/);
        assert.equal(slicer.db.prepare('SELECT count(*) AS n FROM approvals').get()!.n, 0);
      });
    await withBases(async (_main, slicer) => {
      const r = await receive(slicer, 'NERV-01', 'printer.resume', args, good);
      assert.deepEqual([r.card?.decision, r.delivered], ['approve', false]);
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

  it('an approval for another base is refused', async () => {
    await withBases(async (_main, slicer) => {
      const elsewhere = mintPeerApproval('NERV-05', 'printer.start', PRINT)!;
      ownCard(await receive(slicer, 'NERV-01', 'printer.start', PRINT, elsewhere));
    });
  });

  it('a malformed approval is refused', async () => {
    const good = mintPeerApproval('NERV-02', 'printer.start', PRINT)!;
    // One job at a time per base: each malformed approval on a fresh slicing base.
    for (const bad of [
      { ...good, token: 'not-a-token' },
      { ...good, expires: 1.5 },
    ])
      await withBases(async (_main, slicer) => {
        ownCard(await receive(slicer, 'NERV-01', 'printer.start', PRINT, bad));
      });
  });

  it('an approval whose expiry is too far ahead is refused', async () => {
    await withBases(async (_main, slicer) => {
      const ahead = mintPeerApproval('NERV-02', 'printer.start', PRINT, Date.now() + 20 * 60_000)!;
      ownCard(await receive(slicer, 'NERV-01', 'printer.start', PRINT, ahead));
    });
  });

  it('a used approval is still refused after the slicing base restarts', async () => {
    await withBases(async (main, slicer, _home, reopen) => {
      const item = approvedKajiRun(main, PRINT);
      assert.equal((await receive(slicer, 'NERV-01', item.tool, item.args, item.approval)).card?.decision, 'approve');
      ownCard(await receive(reopen(), 'NERV-01', item.tool, item.args, item.approval));
    });
  });

  it('an approval without a worker lease covers nothing', async () => {
    await withBases(async (main, slicer) => {
      const item = approvedKajiRun(main, PRINT);
      const sortie = slicer.ledger.openSortie(OWNER_SOURCE, 'printer.start', 'trusted');
      const out = slicer.runAction(
        sortie,
        { tool: 'printer.start', stage: 'production', args: PRINT },
        undefined,
        undefined,
        undefined,
        item.approval,
      );
      assert.ok(out.approvalId);
      const card = slicer.db.prepare('SELECT decision FROM approvals WHERE id=?').get(out.approvalId) as {
        decision: string | null;
      };
      assert.equal(card.decision, null);
      assert.ok(slicer.db.prepare('SELECT 1 FROM approval_deliveries WHERE approval_id=?').get(out.approvalId));
    });
  });

  it("a valid approval does not skip the printer's own checks: a plate sliced for another material sends nothing", async () => {
    const PRINTER = { host: '192.168.0.50', serial: '00M00A000000000', ca: 'C:\\invented\\printer.cer' };
    await withBases(
      async (main, slicer, home) => {
        const plate = join(home, 'prints-out', 'neutral-foot-tpu.gcode.3mf');
        writeFileSync(plate, slicedPlate(['TPU']));
        writePrinterAccessCode(home, 'ab12cd34');
        let connects = 0;
        Object.assign(slicer, {
          printerConnect: () => {
            connects++;
            throw new Error('the printer must not be reached');
          },
        });
        const args = { gcode3mfPath: plate, material: 'PLA' };
        const item = approvedKajiRun(main, args);
        const r = await receive(slicer, 'NERV-01', item.tool, item.args, item.approval);
        assert.equal(r.card?.decision, 'approve', 'the approval covered the card');
        assert.match(String(r.out.error), /sliced for TPU: nothing was sent/);
        assert.equal(connects, 0);
      },
      { printer: PRINTER },
    );
  });

  it('B-552: its approval is stored before the action runs, so a lost result starts nothing a second time', async () => {
    const PRINTER = { host: '192.168.0.50', serial: '00M00A000000000', ca: 'C:\\invented\\printer.cer' };
    await withBases(
      async (main, slicer, home) => {
        writePrinterAccessCode(home, 'ab12cd34');
        const seen: unknown[] = [];
        Object.assign(slicer, {
          printerConnect: () => {
            const { decision } = slicer.db.prepare('SELECT decision FROM approvals').get() as {
              decision: string | null;
            };
            seen.push([decision, slicer.db.isTransaction]);
            throw new Error('the invented printer does not answer');
          },
        });
        const finished = slicer.ledger.finished.bind(slicer.ledger);
        slicer.ledger.finished = (() => {
          slicer.ledger.finished = finished;
          throw new Error('disk I/O error');
        }) as typeof finished;
        const item = approvedKajiRun(main, PRINT);
        const r = await receive(slicer, 'NERV-01', item.tool, item.args, item.approval);
        assert.deepEqual(seen, [['approve', false]], 'approved and committed before the printer is reached');
        assert.match(String(r.out.error), /does not know whether printer\.start took effect/);
        const job = slicer.db.prepare('SELECT state,result FROM worker_jobs').get() as {
          state: string;
          result: string;
        };
        assert.deepEqual(
          [job.state, (JSON.parse(job.result) as { outcome: string }).outcome],
          ['completed', 'uncertain'],
        );
        slicer.decide(r.out.approvalId!, 'approve', 'owner');
        assert.equal(seen.length, 1, 'a repeat runs nothing');
        const second = await receive(slicer, 'NERV-01', item.tool, item.args, item.approval);
        assert.equal(seen.length, 1, 'the same approval is used once');
        ownCard(second);
      },
      { printer: PRINTER },
    );
  });

  it('an approval covers only a single card: any card it does not approve is delivered', async () => {
    // No covered tool raises several cards today (only memory.remember does); the guard holds if one ever does.
    (PEER_APPROVED_TOOLS as Set<string>).add('memory.remember');
    try {
      await withBases(async (_main, slicer) => {
        const args = { texts: ['Neutral fact one.', 'Neutral fact two.'] };
        const token = mintPeerApproval('NERV-02', 'memory.remember', args)!;
        const session = randomUUID();
        const { epoch } = slicer.workerJobs.open('NERV-01', session);
        const claim = slicer.workerJobs.claim(
          'NERV-01',
          { id: randomUUID(), request: 'remember', tool: 'memory.remember', args },
          { session, epoch, expires: Date.now() + 60_000 },
        );
        const sortie = slicer.ledger.openSortie(OWNER_SOURCE, 'remember', 'trusted');
        const out = slicer.runAction(
          sortie,
          { tool: 'memory.remember', stage: 'production', args },
          claim.lease!,
          undefined,
          undefined,
          token,
        );
        assert.equal(out.approvalIds?.length, 2);
        for (const id of out.approvalIds!) {
          const card = slicer.db.prepare('SELECT decision FROM approvals WHERE id=?').get(id) as {
            decision: string | null;
          };
          assert.equal(card.decision, null);
          assert.ok(slicer.db.prepare('SELECT 1 FROM approval_deliveries WHERE approval_id=?').get(id));
        }
        assert.equal(
          slicer.db.prepare('SELECT 1 FROM peer_approvals_used WHERE token=?').get(token.token),
          undefined,
          'the token is not used',
        );
      });
    } finally {
      (PEER_APPROVED_TOOLS as Set<string>).delete('memory.remember');
    }
  });
});

describe('F-121-T09: the approval goes only to a base that takes one', () => {
  it('an older base, or one not heard lately, gets the plain request and raises its own card', async () => {
    const approval = mintPeerApproval('NERV-02', 'printer.start', PRINT)!;
    const queued = {
      attempted: false,
      deadline: Date.now() + 60_000,
      sequence: 1,
      id: randomUUID(),
      sortieId: 'neutral-sortie',
      base: 'NERV-02',
      tool: 'printer.start',
      args: PRINT,
      request: 'stampa il foot sx di Smoke',
      approval,
    };
    const featuresHeard = new Map<string, { features: string[]; at: number }>();
    const host = {
      nervous: {
        call: async (method: string) =>
          method === 'kaji.outbox' ? [queued] : method.startsWith('kaji.outbox') ? [] : true,
      },
      offersHeard: new Map(),
      featuresHeard,
      resumeListeners: [],
      bases: async () => [],
    } as unknown as RuntimePeersHost;
    const peers = new RuntimePeers(host);
    const sent: RunItem[] = [];
    const sendOnce = async () => {
      const before = sent.length;
      peers.startOutbox(async (_base, item) => {
        sent.push(item);
        return { reached: false };
      }, 3_600_000);
      const end = Date.now() + 5000;
      while (sent.length === before) {
        if (Date.now() > end) throw new Error('nothing was sent');
        await new Promise((done) => setTimeout(done, 5));
      }
      return sent.at(-1)!;
    };
    try {
      assert.equal((await sendOnce()).approval, undefined, 'a base that declared nothing (older NERV)');
      featuresHeard.set('NERV-02', { features: [PEER_APPROVAL_FEATURE], at: Date.now() - 10 * 60_000 });
      assert.equal((await sendOnce()).approval, undefined, 'a declaration not heard lately');
      featuresHeard.set('NERV-02', { features: ['something-else'], at: Date.now() });
      assert.equal((await sendOnce()).approval, undefined, 'a base that takes no approval');
      featuresHeard.set('NERV-02', { features: [PEER_APPROVAL_FEATURE], at: Date.now() });
      assert.deepEqual((await sendOnce()).approval, approval);
    } finally {
      peers.stopTimers();
    }
  });
});
