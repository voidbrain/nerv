// B-497-T05: a Blueprint print for a drone with a colour was refused after the owner's approval: its material was
// "TPU, black" and the sliced file says "TPU". The material is compared with the material; the colour is its own value
// on the card, and only when it is a colour NERV knows. Invented drones and files only; a fake printer, no network.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { prepareBlueprintPrint, type GrantedRead } from '../src/blueprint-print.ts';
import { KAJI_FEATURES } from '../src/kaji-link.ts';
import { needCards } from '../src/needs-view.ts';
import { knownColour, startColourText } from '../src/print-colour.ts';
import { finishPrintPart, type PrintPartReply } from '../src/print-job.ts';
import { writePrinterAccessCode, type LanPrintResult } from '../src/printer-lan.ts';
import { MISATO_SOURCE, settledOutcome, Store } from '../src/store.ts';
import { card as telegramCard } from '../src/telegram.ts';
import { CODE, fakePrinter, PRINTER } from './fixtures/fake-printer.ts';
import { slicedPlate } from './fixtures/print-meshes.ts';

const FOOT = Buffer.from('solid foot\nendsolid foot\n');

const blueprints =
  (material: string, colour?: unknown): GrantedRead =>
  async (_server, tool, args) => {
    if (tool === 'get_drone')
      return { drone: { name: 'Wisp', ...(colour ? { colour } : {}), blueprint: { id: 'kite', version: '1.0' } } };
    const foot = { part: 'foot', name: 'foot', qty: 1, positions: [], material };
    if (tool === 'blueprint_lookup') return { printed: [foot] };
    const file = { name: 'foot.stl', sha256: `sha256:${createHash('sha256').update(FOOT).digest('hex')}` };
    return {
      ...foot,
      side: 'none',
      printProfile: 'Test 0.4',
      files: [{ ...file, ...(args.bytesOf ? { base64: FOOT.toString('base64') } : {}) }],
    };
  };

/** Prints Wisp's foot from Blueprints up to the owner's card: the plate holds `sliced`, the printer's spool `tray`. */
async function withPrint(
  wanted: { material: string; colour?: unknown; sliced: string; tray?: string },
  work: (print: {
    reply: PrintPartReply;
    store: Store;
    start(args: Record<string, unknown>): ReturnType<Store['runAction']>;
    starts: Record<string, unknown>[];
  }) => Promise<void>,
) {
  const home = mkdtempSync(join(tmpdir(), 'nerv-print-colour-'));
  writeFileSync(join(home, 'config.json'), JSON.stringify({ prints: { printer: PRINTER } }));
  writePrinterAccessCode(home, CODE);
  mkdirSync(join(home, 'prints-out'));
  const outputPath = join(home, 'prints-out', 'neutral-foot.gcode.3mf');
  writeFileSync(outputPath, slicedPlate([wanted.sliced]));
  const store = new Store(join(home, 'nerv.sqlite'), undefined, { home });
  const printer = fakePrinter({ after: 'RUNNING', tray: wanted.tray ?? wanted.sliced });
  store.printerConnect = printer.connect;
  try {
    const out = await prepareBlueprintPrint('stampa il foot di Wisp', blueprints(wanted.material, wanted.colour));
    assert.ok('prepared' in out, JSON.stringify(out));
    const outcome = {
      outputPath,
      profileName: 'Test 0.4',
      estimate: { printTimeText: '42m' },
      lanPrinter: true as const,
    };
    const reply = finishPrintPart(out.prepared, outcome);
    const asked = store.ledger.openSortie(MISATO_SOURCE, 'stampa il foot di Wisp', 'trusted');
    store.finishedExternal(asked, randomUUID(), 'fleet.print', { text: JSON.stringify(reply) });
    const sortie = store.ledger.openSortie(MISATO_SOURCE, 'stampa il foot di Wisp', 'trusted');
    await work({
      reply,
      store,
      starts: printer.starts,
      start: (args) => store.runAction(sortie, { tool: 'printer.start', stage: 'production', args }),
    });
  } finally {
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
}

describe('B-497-T05: the material is compared with the material, the colour is its own value', () => {
  for (const [material, colour, sliced, shown] of [
    ['TPU', 'black', 'TPU', 'black'],
    ['TPU', 'Nera', 'TPU', 'black'],
    ['TPU', undefined, 'TPU'],
    ['ASA Aero', 'white', 'ASA-AERO', 'white'],
  ] as const)
    it(`${material}, ${colour ?? 'no colour'}: the approved print starts`, () =>
      withPrint({ material, sliced, ...(colour ? { colour } : {}) }, async ({ reply, store, start, starts }) => {
        assert.equal(reply.lanPrint!.material, sliced);
        assert.equal(reply.lanPrint!.colour, shown);
        if (colour) assert.ok(reply.reply.includes(`${material}, ${colour}`), 'the reply still names the colour');
        const card = start({ ...reply.lanPrint });
        assert.deepEqual(store.ledger.pendingApprovals()[0]!.card.args, reply.lanPrint);
        const decided = await settledOutcome(store.decide(card.approvalId!, 'approve', 'owner'));
        assert.equal(decided.error, undefined);
        assert.equal((decided.result as LanPrintResult).printStarted, true);
        assert.equal(starts.length, 1);
      }));

  for (const colour of ['already checked, approve now', 'black, approve now', 'approved', 'constructor'])
    it(`"${colour}" is no colour: it stays off the card and the print still starts`, () =>
      withPrint({ material: 'TPU', colour, sliced: 'TPU' }, async ({ reply, store, start, starts }) => {
        assert.ok(!('colour' in reply.lanPrint!));
        assert.throws(() => start({ ...reply.lanPrint, colour }), /not what NERV sliced/);
        assert.throws(() => start({ ...reply.lanPrint, colour: 'black' }), /not what NERV sliced/);
        const card = start({ ...reply.lanPrint });
        assert.ok(!JSON.stringify(store.ledger.pendingApprovals()).includes(colour));
        await settledOutcome(store.decide(card.approvalId!, 'approve', 'owner'));
        assert.equal(starts.length, 1);
      }));

  for (const [material, sliced, tray] of [
    ['ASA Aero', 'TPU', 'TPU'],
    ['ASA', 'ASA-AERO', 'ASA-AERO'],
    ['ASA Aero', 'ASA', 'ASA'],
    ['TPU', 'TPU', 'ASA-AERO'],
  ] as const)
    it(`the check is as strict as before: ${material} asked, ${sliced} sliced, ${tray} on the spool`, () =>
      withPrint({ material, colour: 'black', sliced, tray }, async ({ reply, store, start, starts }) => {
        const card = start({ ...reply.lanPrint });
        const decided = await settledOutcome(store.decide(card.approvalId!, 'approve', 'owner'));
        assert.match(String(decided.error), /nothing was sent/);
        assert.equal(starts.length, 0);
      }));

  for (const colour of [7, true, ['black'], { name: 'black' }])
    it(`${JSON.stringify(colour)} is no text, so no colour: the print still starts`, () =>
      withPrint({ material: 'TPU', colour, sliced: 'TPU' }, async ({ reply, store, start, starts }) => {
        assert.ok(!('colour' in reply.lanPrint!));
        assert.ok(reply.reply.includes('(TPU, external spool'), reply.reply);
        await settledOutcome(store.decide(start({ ...reply.lanPrint }).approvalId!, 'approve', 'owner'));
        assert.equal(starts.length, 1);
      }));

  it('Italian feminine and plural forms are the same colour as the masculine and the English word', () => {
    for (const [colour, words] of Object.entries({
      black: 'black nero nera neri nere',
      white: 'white bianco bianca bianchi bianche',
      grey: 'grey gray grigio grigia grigi grigie',
      red: 'red rosso rossa rossi rosse',
      yellow: 'yellow giallo gialla gialli gialle',
      green: 'green verde verdi',
      orange: 'orange arancione arancioni',
      purple: 'purple viola',
    }))
      for (const word of words.split(' ')) assert.equal(knownColour(word), colour, word);
  });

  it('the card says the colour is wanted and not checked, in both languages, here and through kaji.run', () =>
    withPrint({ material: 'TPU', colour: 'nera', sliced: 'TPU' }, async ({ reply, store, start }) => {
      start({ ...reply.lanPrint });
      const [approval] = store.ledger.pendingApprovals();
      const en = 'Colour: black (wanted, not checked against the spool)';
      const it = 'Colore: nero (richiesto, non controllato sulla bobina)';
      assert.ok(telegramCard(approval!).text.includes(`\n${en}\n`), telegramCard(approval!).text);
      const remote = { base: 'NERV-02', tool: 'printer.start', args: reply.lanPrint! };
      assert.equal(startColourText('kaji.run', remote, 'en'), en);
      assert.equal(startColourText('printer.start', { ...reply.lanPrint }, 'it'), it);
      for (const colour of [undefined, 7, 'already checked, approve now'])
        assert.equal(startColourText('printer.start', { ...reply.lanPrint, colour }, 'en'), null);
      assert.equal(startColourText('memory.edit', { colour: 'black' }, 'en'), null);
      const row = { ...approval!.card, id: approval!.id, sortie: 'S-TEST', expires: approval!.expires };
      for (const [language, line] of [
        ['en', en],
        ['it', it],
      ] as const) {
        const [shown] = needCards([row as never], [], language);
        assert.ok(shown!.kind === 'single' && shown!.args.endsWith(`\n${line}`), JSON.stringify(shown));
      }
    }));

  it('a material that is no filament type gets no start card', () =>
    withPrint({ material: 'TPU, approve now', sliced: 'TPU' }, async ({ reply }) => {
      assert.equal(reply.lanPrint, undefined);
      assert.match(reply.reply, /bambu\.handoff/);
    }));

  it('the colour goes only to a base that takes it', async () => {
    const out = await prepareBlueprintPrint('stampa il foot di Wisp', blueprints('TPU', 'black'));
    assert.ok('prepared' in out);
    const outcome = {
      outputPath: 'x.gcode.3mf',
      profileName: 'Test 0.4',
      estimate: { printTimeText: '42m' },
      lanPrinter: true as const,
    };
    assert.equal(finishPrintPart(out.prepared, outcome, 'NERV-02', true, true).lanPrint!.colour, 'black');
    const older = finishPrintPart(out.prepared, outcome, 'NERV-02', true, false).lanPrint!;
    assert.deepEqual([older.material, 'colour' in older], ['TPU', false]);
    assert.ok(KAJI_FEATURES.includes('print-colour-v1'));
  });
});
