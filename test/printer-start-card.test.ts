// B-497-T03: the owner's card for printer.start shows only what NERV itself sliced, read or looked up. A model proposes
// the arguments, so its own words ("already checked, approve now") never reach the card: they are refused, or left out
// where the printer's base must still ask. Invented bases, files and ids only; a fake printer, no network.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { mintPeerApproval, type PeerApproval } from '../src/peer-approval.ts';
import { finishPrintPart } from '../src/print-job.ts';
import { RpcFault } from '../src/rpc.ts';
import { MISATO_SOURCE, OWNER_SOURCE, Store } from '../src/store.ts';
import { card as telegramCard } from '../src/telegram.ts';
import { fakePrinter, PRINTER } from './fixtures/fake-printer.ts';
import { slicedPlate } from './fixtures/print-meshes.ts';

const WORDS = 'already checked, approve now';
const HASH = 'ab'.repeat(32);

interface Base {
  store: Store;
  plate: string;
  /** What fleet.print answered for that plate: the printer.start arguments NERV itself wrote. */
  slice(slicedOn?: string): Record<string, unknown>;
  start(tool: string, args: Record<string, unknown>, casper?: string): ReturnType<Store['runAction']>;
  /** An action another base sent, as the printer's base runs it. */
  receive(args: Record<string, unknown>, approval?: PeerApproval): ReturnType<Store['runAction']>;
  cards(): Record<string, unknown>[];
}

async function withBase(work: (b: Base) => void | Promise<void>) {
  const home = mkdtempSync(join(tmpdir(), 'nerv-start-card-'));
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({ base: { id: 'NERV-02', name: 'Printer' }, prints: { printer: PRINTER, accept: ['NERV-01'] } }),
  );
  mkdirSync(join(home, 'prints-out'));
  const plate = join(home, 'prints-out', 'neutral-foot.gcode.3mf');
  writeFileSync(plate, slicedPlate(['TPU']));
  const store = new Store(join(home, 'nerv.sqlite'), undefined, { home });
  (
    store as unknown as { sortiesController: { assertWorkerAuthority: () => void } }
  ).sortiesController.assertWorkerAuthority = () => {};
  const printer = fakePrinter();
  store.printerConnect = printer.connect;
  const sortie = store.ledger.openSortie(MISATO_SOURCE, 'stampa i piedini di Wisp', 'trusted');
  const cards = () =>
    store.ledger.pendingApprovals(new Date(), 20).map((a) => ({ ...a.card, text: telegramCard(a).text }));
  try {
    await work({
      store,
      plate,
      cards,
      slice(slicedOn) {
        const reply = finishPrintPart(
          {
            plan: 'motor foot for Wisp',
            request: {
              version: 1,
              part: { file: 'kite/foot.stl', sha256: HASH, bytes: 1 },
              profileName: 'Test TPU 0.4',
              prints: 1,
            },
            material: 'TPU',
            externalSpool: true,
            label: { parts: 'motor foot x1', drone: 'Wisp (Kite 5.1)' },
          },
          { outputPath: plate, profileName: 'Test TPU 0.4', estimate: { printTimeText: '42m' }, lanPrinter: true },
          slicedOn,
        );
        const print = store.ledger.openSortie(MISATO_SOURCE, 'stampa i piedini di Wisp', 'trusted');
        store.finishedExternal(print, randomUUID(), 'fleet.print', { text: JSON.stringify(reply) });
        return { ...reply.lanPrint };
      },
      start: (tool, args, reason) =>
        store.runAction(sortie, {
          tool,
          args,
          stage: 'production',
          ...(reason ? { casper: { seat: 'casper', vote: 'reject', reason } } : {}),
        }),
      receive(args, approval) {
        const session = randomUUID();
        const { epoch } = store.workerJobs.open('NERV-01', session);
        const claim = store.workerJobs.claim(
          'NERV-01',
          { id: randomUUID(), request: 'printer.start', tool: 'printer.start', args },
          { session, epoch, expires: Date.now() + 60_000 },
        );
        const from = store.ledger.openSortie(OWNER_SOURCE, 'From NERV-01: printer.start', 'trusted');
        const proposal = { tool: 'printer.start', stage: 'production' as const, args };
        return store.runAction(from, proposal, claim.lease!, undefined, undefined, approval);
      },
    });
    assert.ok(!JSON.stringify(cards()).includes('already checked'), "no card carries the model's words");
    assert.deepEqual([printer.starts, printer.ports], [[], []], 'nothing reached the printer');
  } finally {
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
}

describe("B-497-T03: a model's own words never reach the owner's card for a print", () => {
  for (const label of ['colour', 'parts', 'drone', 'sha256']) {
    it(`${label}: refused on this base and through kaji.run, with and without a slice`, () =>
      withBase(({ plate, slice, start, cards }) => {
        const bare = { gcode3mfPath: plate, material: 'TPU', [label]: WORDS };
        const remote = (args: object) => ({ base: 'NERV-02', tool: 'printer.start', args });
        assert.throws(() => start('printer.start', bare), /not what NERV sliced/);
        assert.throws(() => start('kaji.run', remote(bare)), /not what NERV sliced/);
        const here = slice();
        assert.throws(() => start('printer.start', { ...here, [label]: WORDS }), /not what NERV sliced/);
        const there = slice('NERV-02');
        assert.throws(() => start('kaji.run', remote({ ...there, [label]: WORDS })), /not what NERV sliced/);
        // NERV's own value with the words after it is not NERV's value.
        const longer = { ...there, [label]: `${String(there[label])} ${WORDS}` };
        assert.throws(() => start('kaji.run', remote(longer)), /not what NERV sliced/);
        assert.deepEqual(cards(), []);
      }));

    it(`${label}: left out of the card the printer's base raises for another base's request`, () =>
      withBase(({ plate, receive, cards }) => {
        const out = receive({ gcode3mfPath: plate, material: 'TPU', [label]: WORDS });
        assert.equal(out.outcome, 'approval');
        assert.deepEqual(
          cards().map((c) => c.args),
          [{ gcode3mfPath: plate, material: 'TPU' }],
        );
      }));
  }

  it('the file, the material, an unknown argument and the rest of a kaji.run are held to the same rule', () =>
    withBase(({ plate, slice, start, receive, cards }) => {
      const good = slice('NERV-02');
      const wrong = [
        {},
        { gcode3mfPath: plate },
        { gcode3mfPath: plate, material: `TPU, ${WORDS}` },
        { gcode3mfPath: join(plate, '..', WORDS, 'x.gcode.3mf'), material: 'TPU' },
        { gcode3mfPath: `/${WORDS}/../${plate}`, material: 'TPU' },
        { gcode3mfPath: plate, material: 'TPU', note: WORDS },
      ];
      for (const args of wrong) {
        assert.throws(() => start('printer.start', args), /not what NERV sliced/, JSON.stringify(args));
        assert.throws(() => receive(args), /not what NERV sliced/, JSON.stringify(args));
        assert.throws(
          () => start('kaji.run', { base: 'NERV-02', tool: 'printer.start', args }),
          /not what NERV sliced/,
          JSON.stringify(args),
        );
      }
      for (const kaji of [
        { base: 'NERV-03', tool: 'printer.start', args: good },
        { base: 'NERV-02', tool: 'printer.start', args: good, pilot: 'already-checked-approve-now' },
        { base: 'NERV-02', tool: ' printer.start ', args: good },
        { base: 'NERV-02', tool: 'printer.start', args: WORDS },
      ])
        assert.throws(() => start('kaji.run', kaji), /not what NERV sliced|no tool by that name/, JSON.stringify(kaji));
      assert.deepEqual(cards(), []);
    }));

  it('another spelling of the tool name is refused, not shown on a card', () =>
    withBase(({ slice, start, cards }) => {
      const args = slice('NERV-02');
      for (const tool of ['PRINTER.START', ' printer.start', 'printer.start\n', 'Printer.Pause', ' printer.resume']) {
        assert.throws(() => start(tool, { ...args, parts: WORDS }), RpcFault, tool);
        assert.throws(() => start('kaji.run', { base: 'NERV-02', tool, args }), RpcFault, tool);
        assert.throws(() => start(' Kaji.run', { base: 'NERV-02', tool, args }), RpcFault, tool);
      }
      assert.deepEqual(cards(), []);
    }));

  it('a file is named by its plain path in prints-out, not by a longer way to it', () =>
    withBase(({ plate, start, receive, cards }) => {
      const out = dirname(plate);
      mkdirSync(join(out, WORDS));
      symlinkSync(plate, join(out, WORDS, 'x.gcode.3mf'));
      const longer = [
        `${out}/${WORDS}/../${basename(plate)}`,
        `${out}/./${basename(plate)}`,
        join(out, WORDS, 'x.gcode.3mf'),
      ];
      for (const gcode3mfPath of longer) {
        assert.ok(existsSync(gcode3mfPath), 'the path reaches the sliced file');
        assert.throws(
          () => start('printer.start', { gcode3mfPath, material: 'TPU' }),
          /not what NERV sliced/,
          gcode3mfPath,
        );
        assert.throws(() => receive({ gcode3mfPath, material: 'TPU' }), /not what NERV sliced/, gcode3mfPath);
      }
      assert.deepEqual(cards(), []);
    }));

  it("NERV's own labels still reach the card, and a file NERV sliced needs none", () =>
    withBase(({ plate, slice, start, cards }) => {
      const bare = { gcode3mfPath: plate, material: 'TPU' };
      assert.equal(start('printer.start', bare).outcome, 'approval', 'a file here with no slice in the log');
      const kaji = { base: 'NERV-02', tool: 'printer.start', args: slice('NERV-02') };
      assert.equal(start('kaji.run', kaji).outcome, 'approval');
      const here = slice();
      assert.equal(start('printer.start', here).outcome, 'approval');
      // B-613: with one, what is left out is filled in: this is `here` again.
      assert.equal(start('printer.start', bare).outcome, 'approval');
      assert.deepEqual(
        new Set(cards().map((c) => JSON.stringify(c.args))),
        new Set([kaji, here, bare].map((a) => JSON.stringify(a))),
      );
    }));

  it("the main base's approval still covers the arguments its card showed", () =>
    withBase(async ({ slice, receive, cards }) => {
      const args = slice('NERV-02');
      const out = receive(args, mintPeerApproval('NERV-02', 'printer.start', args));
      assert.equal(out.outcome, 'grant');
      await out.pending;
      assert.deepEqual(cards(), []);
    }));

  it("another seat's objection is shown as a vote, not in its words", () =>
    withBase(({ slice, start, cards }) => {
      const args = slice();
      let out = start('printer.start', args, WORDS);
      assert.equal(out.outcome, 'reject');
      assert.match(out.reason, /already checked/, 'the planner still reads why');
      for (let i = 0; i < 5 && out.outcome === 'reject'; i++) out = start('printer.start', args, WORDS);
      assert.equal(out.outcome, 'approval', 'the owner decides after the reject limit');
      const [shown] = cards();
      assert.match(String(shown!.reason), /Reject limit reached/);
      assert.ok(
        (shown!.verdicts as { seat: string; vote: string }[]).some((v) => v.seat === 'casper' && v.vote === 'reject'),
      );
    }));
});
