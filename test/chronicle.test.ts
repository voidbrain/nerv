import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { gradeRubric, validatePack, type Rubric } from '@voidbrain/gauntlet-protocol';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.ts';
import { composeBrief } from '../src/brief.ts';
import { Registry, canonical, createRootKey, signRecord, unlockRootKey, type RegistryBody } from '../src/kaji.ts';
import {
  CHRONICLER_PILOT,
  chronicleDays,
  buildEvaChroniclePrompt,
  composeChronicle,
  composeEvaChronicle,
  composeEvaChronicleWithStored,
  dashboardChronicleEntries,
  ensureEvaChronicleDay,
  gatherMilestones,
  readEvaChronicleEntry,
  retellChronicleDayWithPilot,
  verifyChronicleMentionsOnlyDayFacts,
  type Milestone,
} from '../src/chronicle.ts';
const pub = () => generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const m = (at: string, kind: Milestone['kind'], subject: string, detail: string, source: string): Milestone => ({
  at,
  kind,
  subject,
  detail,
  source,
});
test('one entry per local day, newest day first, in the order things happened; days with nothing have no entry', () => {
  const days = chronicleDays(
    [
      m('2030-01-02T08:00:00Z', 'pilot.created', 'Fuyutsuki', 'history', 'S-AAAA'),
      // 23:30 UTC on 1 January is 00:30 on 2 January in Rome: the owner's day, not UTC's.
      m('2030-01-01T23:30:00Z', 'base.enrolled', 'Tabgha', 'NERV-02', 'registry:11111111'),
      m('2030-01-01T09:00:00Z', 'base.main', 'Lilith', 'NERV-01', 'registry:22222222'),
      m('2030-01-05T09:00:00Z', 'remote.first', 'Tabgha', 'reminders.add', 'S-BBBB'),
      m('not a time', 'base.revoked', 'Ghost', 'NERV-09', 'registry:33333333'),
      { ...m('2030-01-05T10:00:00Z', 'base.revoked', 'Bad', 'X', 'registry:4'), kind: 'outage' as Milestone['kind'] },
    ],
    'Europe/Rome',
  );
  assert.deepEqual(
    days.map((d) => [d.day, d.milestones.map((x) => x.subject)]),
    [
      ['2030-01-05', ['Tabgha']],
      ['2030-01-02', ['Tabgha', 'Fuyutsuki']],
      ['2030-01-01', ['Lilith']],
    ],
    'no entry for 3 and 4 January; an unreadable time or an unknown kind is left out, never guessed',
  );
  assert.deepEqual(
    chronicleDays(
      days.flatMap((d) => d.milestones),
      'Europe/Rome',
      new Date('2030-01-03T00:00:00Z'),
    ).map((d) => d.day),
    ['2030-01-05'],
    'since leaves out older days',
  );
});
test('the Simple chronicle names every fact with its source, in English and Italian, and says when nothing is recorded', () => {
  const days = chronicleDays(
    [
      m('2030-01-01T09:00:00Z', 'base.enrolled', 'Tabgha', 'NERV-02', 'registry:11111111'),
      m('2030-01-01T10:00:00Z', 'remote.first', 'Tabgha', 'reminders.add', 'S-BBBB'),
      m('2030-01-01T11:00:00Z', 'pilot.created', 'Fuyutsuki', 'history', 'S-AAAA'),
    ],
    'Europe/Rome',
  );
  assert.equal(
    composeChronicle(days, 'en'),
    'Base chronicle\n\n2030-01-01\n• Tabgha (NERV-02) joined the agency. [registry:11111111]\n• First action run on Tabgha: reminders.add. [S-BBBB]\n• New pilot: Fuyutsuki, for history. [S-AAAA]',
  );
  assert.match(
    composeChronicle(days, 'it'),
    /^Cronaca della base\n\n2030-01-01\n• La base Tabgha \(NERV-02\) è entrata/,
  );
  assert.equal(composeChronicle([], 'en'), 'Base chronicle\nNothing recorded yet.');
  assert.equal(composeChronicle([], 'it'), 'Cronaca della base\nAncora nulla di registrato.');
});
test('across the store, the ledger and the registry: only recorded milestones, each with a source that leads to its record', () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-chronicle-'));
  try {
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({ models: { local: { baseUrl: 'http://127.0.0.1:9/v1', model: 'm' } } }),
    );
    const store = new Store(join(home, 'nerv.sqlite'), undefined, { home });
    const k = createRootKey('correct horse battery');
    const root = unlockRootKey(k.file, 'correct horse battery');
    const registry = new Registry(store.db, k.publicKey);
    const enrol = (serial: number, baseId: string, name: string, issued: string): RegistryBody => ({
      kind: 'enrol',
      serial,
      baseId,
      name,
      publicKey: pub(),
      address: '100.64.0.2',
      issued,
    });
    const records = [
      signRecord(root.privateKey, enrol(1, 'NERV-01', 'Lilith', '2030-01-01T09:00:00.000Z')),
      signRecord(root.privateKey, enrol(2, 'NERV-02', 'Tabgha', '2030-01-02T09:00:00.000Z')),
      signRecord(root.privateKey, { kind: 'main', serial: 3, baseId: 'NERV-01', issued: '2030-01-02T10:00:00.000Z' }),
      signRecord(root.privateKey, enrol(4, 'NERV-02', 'Tabgha', '2030-01-03T09:00:00.000Z')),
      signRecord(root.privateKey, { kind: 'revoke', serial: 5, baseId: 'NERV-02', issued: '2030-01-04T09:00:00.000Z' }),
    ];
    for (const r of records) registry.add(r);
    // A pilot proposed and approved (it runs), and one turned down (it never ran, so it is not a milestone).
    const propose = (id: string, name: string) => {
      const sortie = store.ledger.openSortie('marduk', 'New pilot', 'trusted');
      const r = store.runAction(sortie, {
        tool: 'pilots.create',
        args: { id, name, domain: 'history', keywords: ['history'] },
        stage: 'production',
      });
      return { sortie, approvalId: r.approvalId! };
    };
    const made = propose('fuyutsuki', 'Fuyutsuki');
    store.decide(made.approvalId, 'approve', 'cli');
    const refused = propose('other', 'Other');
    store.decide(refused.approvalId, 'reject', 'cli');
    // Remote actions: one that failed, then the first that ran, then a later one that also ran.
    const sortie = store.ledger.openSortie('owner', 'Remote work', 'trusted');
    const failed = store.queueRemote(sortie, 'NERV-02', 'notes.add', {});
    store.outboxDone(failed.id, { outcome: 'grant', error: 'disk full' });
    const first = store.queueRemote(sortie, 'NERV-02', 'reminders.add', {});
    store.outboxDone(first.id, { outcome: 'grant', result: {} });
    const later = store.queueRemote(sortie, 'NERV-02', 'reminders.cancel', {});
    store.outboxDone(later.id, { outcome: 'grant', result: {} });
    const asked = store.queueRemote(sortie, 'NERV-01', 'reminders.add', {});
    store.outboxDone(asked.id, { outcome: 'approval', approvalId: 'x' });

    const found = gatherMilestones(store.db, k.publicKey);
    const id = (i: number) =>
      'registry:' + createHash('sha256').update(canonical(records[i]!)).digest('hex').slice(0, 8);
    assert.deepEqual(
      found.filter((x) => x.source.startsWith('registry:')).map((x) => [x.kind, x.subject, x.at, x.source]),
      [
        ['base.enrolled', 'Lilith', '2030-01-01T09:00:00.000Z', id(0)],
        ['base.enrolled', 'Tabgha', '2030-01-02T09:00:00.000Z', id(1)],
        ['base.main', 'Lilith', '2030-01-02T10:00:00.000Z', id(2)],
        ['base.reenrolled', 'Tabgha', '2030-01-03T09:00:00.000Z', id(3)],
        ['base.revoked', 'Tabgha', '2030-01-04T09:00:00.000Z', id(4)],
      ],
      'dated by the signed issue time, named by the enrolment',
    );
    const stored = (store.db.prepare('SELECT id FROM registry').all() as { id: string }[]).map((r) => r.id.slice(0, 8));
    for (let i = 0; i < records.length; i++)
      assert.ok(stored.includes(id(i).slice('registry:'.length)), 'each registry source is a stored record ID');
    const pilots = found.filter((x) => x.kind === 'pilot.created');
    assert.deepEqual(
      pilots.map((x) => [x.subject, x.detail, x.source]),
      [['Fuyutsuki', 'history', 'S-' + made.sortie.slice(0, 4).toUpperCase()]],
      'only the approved pilot, linked to its sortie',
    );
    const remote = found.filter((x) => x.kind === 'remote.first');
    assert.deepEqual(
      remote.map((x) => [x.subject, x.detail, x.source]),
      [['Tabgha', 'reminders.add', 'S-' + sortie.slice(0, 4).toUpperCase()]],
      'per base the first action that ran: not the failed one, not the later one, not one only waiting for approval',
    );
    assert.deepEqual(
      gatherMilestones(store.db).map((x) => [x.kind, x.subject, x.source]),
      found
        .filter((x) => !x.source.startsWith('registry:'))
        .map((x) => [x.kind, x.kind === 'remote.first' ? 'NERV-02' : x.subject, x.source]),
      'no root: no registry milestones, and a base is shown by its ID',
    );
    store.db.close();

    // The command the owner runs.
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        models: { local: { baseUrl: 'http://127.0.0.1:9/v1', model: 'm' } },
        kaji: { root: k.publicKey },
        timeZone: 'Europe/Rome',
        language: 'en',
      }),
    );
    const run = (...args: string[]) =>
      spawnSync(process.execPath, ['src/cli.ts', 'chronicle', ...args], {
        env: { ...process.env, NERV_HOME: home, NERV_OLLAMA: 'http://127.0.0.1:9' },
        encoding: 'utf8',
      });
    const all = run('3660');
    assert.equal(all.status, 0, all.stderr);
    assert.match(all.stdout, /^Base chronicle\n\n\d{4}-\d{2}-\d{2}\n/);
    assert.match(
      all.stdout,
      /2030-01-02\n• Tabgha \(NERV-02\) joined the agency\. \[registry:[0-9a-f]{8}\]\n• Lilith \(NERV-01\) became the main base\./,
    );
    assert.match(all.stdout, /• New pilot: Fuyutsuki, for history\. \[S-[0-9A-F]{4}\]/);
    assert.match(all.stdout, /• First action run on Tabgha: reminders\.add\. \[S-[0-9A-F]{4}\]/);
    assert.doesNotMatch(all.stdout, /Other|notes\.add|reminders\.cancel/);
    assert.match(run('0').stderr, /Usage: chronicle \[DAYS\]/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('F-054-T02: Chronicler pilot is writer-only Proto and its Eva retelling is rejected when it invents off-day facts', async () => {
  assert.equal(CHRONICLER_PILOT.stage, 'prototype');
  assert.deepEqual(CHRONICLER_PILOT.tools, []);

  const day = {
    day: '2030-01-02',
    milestones: [m('2030-01-02T09:00:00Z', 'base.enrolled', 'Tabgha', 'NERV-02', 'registry:a1b2c3d4')],
  };

  const grounded = await retellChronicleDayWithPilot(
    day,
    async () => '2030-01-02 — From Terminal Dogma: Tabgha (NERV-02) answered the agency call. [registry:a1b2c3d4]',
    'en',
  );
  assert.equal(grounded.grounded, true);
  assert.equal(grounded.fallback, false);
  assert.match(grounded.text, /NERV-02/);

  const badCheck = verifyChronicleMentionsOnlyDayFacts(
    '2030-01-02 — Tabgha (NERV-02) and Golgotha (NERV-99) joined. [registry:a1b2c3d4]',
    day,
  );
  assert.equal(badCheck.ok, false);
  assert.match(badCheck.reason ?? '', /NERV-99/);

  const rejected = await retellChronicleDayWithPilot(
    day,
    async () => '2030-01-02 — Tabgha (NERV-02) and invented NERV-99 joined [registry:a1b2c3d4].',
    'en',
  );
  assert.equal(rejected.grounded, true);
  assert.equal(rejected.fallback, true);
  assert.ok(rejected.text.startsWith(composeEvaChronicle([day], 'en')), 'fallback keeps the template entry');
  assert.match(rejected.text, /Template entry/, 'and says quietly that it is the template');
});

test("F-151-T03: the Eva prompt carries the approved C voice, its hard limits, the language and the day's facts", () => {
  const day = {
    day: '2030-01-02',
    milestones: [
      m('2030-01-02T09:00:00Z', 'base.enrolled', 'Tabgha', 'NERV-02', 'registry:a1b2c3d4'),
      m('2030-01-02T10:00:00Z', 'remote.first', 'Tabgha', 'reminders.add', 'S-BBBB'),
    ],
  };
  const prompt = buildEvaChroniclePrompt(day, 'en');
  assert.match(prompt, /Fuyutsuki/);
  assert.match(prompt, /deputy commander/i, "Fuyutsuki keeps the day's log as deputy commander");
  assert.match(prompt, /organisation|organization/i, 'the agency is the organisation');
  assert.match(prompt, /installations?/i, 'bases are installations');
  assert.match(prompt, /drill/i, 'a test run is a drill');
  assert.match(prompt, /night shift/i, 'an outage is an incident on the night shift');
  assert.match(prompt, /dry/i, 'register C: one dry line');
  assert.match(prompt, /two to four sentences/i, 'length per day plus an optional closing line');
  assert.match(prompt, /exactly as recorded/i, 'every recorded source appears written exactly as recorded');
  assert.match(prompt, /\[registry:/, 'sources are shown as recorded, in square brackets');
  assert.match(prompt, /does not record/i, "nothing outside the day's facts may be named");
  assert.match(prompt, /script or dialogue/i, 'no quoting or reproduction of any existing script or dialogue');
  assert.match(prompt, /translated word for word/i, 'written natively, never translated word for word');
  assert.match(prompt, /cold technical/i, 'no field names, no bare lists, no cold technical tone');
  assert.match(prompt, /English/, 'the requested language is named');
  assert.ok(prompt.includes(JSON.stringify(day.milestones)), "the day's milestones JSON is the facts");
  assert.ok(prompt.includes('2030-01-02') && prompt.includes('NERV-02') && prompt.includes('S-BBBB'));

  const it = buildEvaChroniclePrompt(day, 'it');
  assert.match(it, /Italian/, 'the builder is language-aware');
  assert.ok(it.includes(JSON.stringify(day.milestones)));
});

test('F-151-T03: a grounded model reply is returned as written; verifier failure, model error or no usable reply falls back to the template, labelled, in the entry language', async () => {
  const day = {
    day: '2030-01-02',
    milestones: [m('2030-01-02T09:00:00Z', 'base.enrolled', 'Tabgha', 'NERV-02', 'registry:a1b2c3d4')],
  };
  const voice =
    '2030-01-02. The installation at Tabgha was brought into the fold, papers signed [registry:a1b2c3d4]. Someone had remembered to leave the gates unlocked. Noted. Filed.';
  const ok = await retellChronicleDayWithPilot(day, async () => `  ${voice}\n\n`, 'en');
  assert.equal(ok.grounded, true);
  assert.equal(ok.fallback, false);
  assert.equal(ok.text, voice, 'a passing reply is returned verbatim (trimmed), not rewritten');

  const missing = await retellChronicleDayWithPilot(
    day,
    async () => 'A quiet day at the installation, gates left open.',
    'en',
  );
  assert.equal(missing.fallback, true, 'a reply omitting a recorded source fails the gate');
  assert.ok(missing.text.startsWith(composeEvaChronicle([day], 'en')));
  assert.ok(
    missing.text.endsWith('\n\n(Template entry: not written by the local model.)'),
    'the entry says so quietly',
  );

  const threw = await retellChronicleDayWithPilot(
    day,
    async () => {
      throw new Error('model unavailable');
    },
    'it',
  );
  assert.equal(threw.fallback, true);
  assert.ok(threw.text.startsWith(composeEvaChronicle([day], 'it')));
  assert.ok(
    threw.text.endsWith('\n\n(Voce dal template: non scritta dal modello locale.)'),
    'labelled in the entry language',
  );

  // Empty reply retries once then falls back to the labelled template (at most 2 calls).
  let emptyCalls = 0;
  const empty = await retellChronicleDayWithPilot(
    day,
    async () => {
      emptyCalls++;
      return '   ';
    },
    'en',
  );
  assert.equal(emptyCalls, 2, 'at most one retry before falling back');
  assert.equal(empty.fallback, true);

  // First draft omits a source; the single retry fixes it and succeeds.
  let retryCalls = 0;
  const retried = await retellChronicleDayWithPilot(
    day,
    async () => {
      retryCalls++;
      return retryCalls === 1 ? 'Tabgha joined quietly.' : voice;
    },
    'en',
    { model: 'gemma4:26b' },
  );
  assert.equal(retryCalls, 2);
  assert.equal(retried.fallback, false);
  assert.equal(retried.text, voice);
  assert.equal(retried.writer, 'gemma4:26b');

  // Primary model fails to load -> configured fallback model succeeds.
  const viaFallback = await retellChronicleDayWithPilot(
    day,
    async () => {
      throw new Error('primary model failed to load');
    },
    'en',
    {
      model: 'gemma4:26b',
      fallbackModelName: 'gemma4:12b',
      fallbackModel: async () => voice,
    },
  );
  assert.equal(viaFallback.fallback, false);
  assert.equal(viaFallback.text, voice);
  assert.equal(viaFallback.writer, 'gemma4:12b');

  // Both primary and fallback models fail -> labelled template with writer = 'template'.
  const bothFailed = await retellChronicleDayWithPilot(
    day,
    async () => {
      throw new Error('primary down');
    },
    'en',
    {
      model: 'gemma4:26b',
      fallbackModelName: 'gemma4:12b',
      fallbackModel: async () => {
        throw new Error('fallback down');
      },
    },
  );
  assert.equal(bothFailed.fallback, true);
  assert.equal(bothFailed.writer, 'template');
});

test('F-151-T04: Eva entries are stored once per day and language with writer, never auto-regenerated, explicitly rewritable, and separate from Simple across store and CLI', async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-chronicle-store-'));
  try {
    const k = createRootKey('correct horse battery');
    const root = unlockRootKey(k.file, 'correct horse battery');
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        language: 'en',
        timeZone: 'UTC',
        models: { local: { baseUrl: 'http://127.0.0.1:9/v1', model: 'm' } },
        kaji: { root: k.publicKey },
      }),
    );
    const store = new Store(join(home, 'nerv.sqlite'), undefined, { home });
    const reg = new Registry(store.db, k.publicKey);
    const enrolledAt = new Date(Date.now() - 86_400_000).toISOString();
    const enrolled = signRecord(root.privateKey, {
      kind: 'enrol',
      serial: 1,
      baseId: 'NERV-02',
      name: 'Tabgha',
      publicKey: pub(),
      address: '100.64.0.2',
      issued: enrolledAt,
    });
    reg.add(enrolled);
    const grouped = chronicleDays(gatherMilestones(store.db, k.publicKey), 'UTC');
    assert.equal(grouped.length, 1);
    const day = grouped[0]!;
    const source = day.milestones[0]!.source;

    // Schema holds only day, language, text, writer, grounded, fallback, written_at (no prompt or conversation columns).
    const cols = (store.db.prepare('PRAGMA table_info(chronicle_eva_entries)').all() as Array<{ name: string }>).map(
      (c) => c.name,
    );
    assert.deepEqual(cols, ['day', 'language', 'text', 'writer', 'grounded', 'fallback', 'written_at']);

    // First write calls the model once and stores the entry.
    let enCalls = 0;
    const enText = `${day.day}. The installation at Tabgha was brought into the fold [${source}]. Someone had left the kettle on. Noted.`;
    const first = await ensureEvaChronicleDay(
      store.db,
      day,
      async () => {
        enCalls++;
        return enText;
      },
      'en',
      { model: 'gemma4:26b', now: () => new Date('2030-01-03T03:00:00Z') },
    );
    assert.equal(enCalls, 1);
    assert.equal(first.day, day.day);
    assert.equal(first.language, 'en');
    assert.equal(first.text, enText);
    assert.equal(first.writer, 'gemma4:26b');
    assert.equal(first.grounded, true);
    assert.equal(first.fallback, false);
    assert.equal(first.writtenAt, '2030-01-03T03:00:00.000Z');

    // Asking again without overwrite does NOT call the model.
    const second = await ensureEvaChronicleDay(
      store.db,
      day,
      async () => {
        enCalls++;
        return 'should not be called';
      },
      'en',
      { model: 'gemma4:26b' },
    );
    assert.equal(enCalls, 1, 'second call returns stored entry without calling the model');
    assert.equal(second.text, enText);

    // Italian is stored separately from English for the same day.
    const itText = `${day.day}. L'installazione di Tabgha è entrata nei registri [${source}]. Annotato. Archiviato.`;
    const itEntry = await ensureEvaChronicleDay(store.db, day, async () => itText, 'it', {
      model: 'gemma4:26b',
      now: () => new Date('2030-01-03T03:05:00Z'),
    });
    assert.equal(itEntry.language, 'it');
    assert.equal(readEvaChronicleEntry(store.db, day.day, 'en')?.text, enText);
    assert.equal(readEvaChronicleEntry(store.db, day.day, 'it')?.text, itText);

    // Explicit owner rewrite replaces only that day and language.
    const rewrittenText = `${day.day}. Tabgha joined headquarters before dawn [${source}]. Filed.`;
    const rewritten = await ensureEvaChronicleDay(store.db, day, async () => rewrittenText, 'en', {
      model: 'gemma4:12b',
      overwrite: true,
      now: () => new Date('2030-01-03T04:00:00Z'),
    });
    assert.equal(rewritten.text, rewrittenText);
    assert.equal(rewritten.writer, 'gemma4:12b');
    assert.equal(readEvaChronicleEntry(store.db, day.day, 'en')?.text, rewrittenText);
    assert.equal(readEvaChronicleEntry(store.db, day.day, 'it')?.text, itText, 'other language untouched');

    // Simple version never reads the Eva store; Eva reader returns stored text + writer.
    const plain = composeChronicle(grouped, 'en');
    assert.ok(!plain.includes('gemma4:12b') && !plain.includes('headquarters before dawn'));
    const evaRendered = composeEvaChronicleWithStored(grouped, 'en', store.db);
    assert.ok(evaRendered.includes(rewrittenText));
    assert.ok(evaRendered.includes('written by gemma4:12b'));

    // Join test through the real CLI: Simple stays plain; --eva reads stored entry and writer; --lang it reads Italian.
    store.close();
    const runCli = (args: string[]) => {
      const res = spawnSync(process.execPath, ['src/cli.ts', ...args], {
        env: { ...process.env, NERV_HOME: home },
        encoding: 'utf8',
      });
      assert.equal(res.status, 0, res.stderr);
      return res.stdout;
    };
    const cliSimple = runCli(['chronicle', '30']);
    assert.equal(cliSimple.trim(), plain.trim(), 'CLI Simple matches composeChronicle byte-for-byte');
    const cliEvaEn = runCli(['chronicle', '30', '--eva']);
    assert.ok(cliEvaEn.includes(rewrittenText), 'CLI --eva shows stored English Eva text');
    assert.ok(cliEvaEn.includes('written by gemma4:12b'), 'CLI --eva shows the writer');
    const cliEvaIt = runCli(['chronicle', '30', '--eva', '--lang', 'it']);
    assert.ok(cliEvaIt.includes(itText), 'CLI --eva --lang it shows stored Italian Eva text');
    assert.ok(cliEvaIt.includes('gemma4:26b'), 'CLI --eva --lang it shows the Italian writer');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('F-151-T06: nerv-chronicle Gauntlet pack validates and grades English, Italian, and thin-day grounding deterministically', () => {
  const raw = JSON.parse(readFileSync(new URL('../evals/gauntlet/nerv-chronicle-v1.json', import.meta.url), 'utf8'));
  const pack = validatePack(raw);
  assert.equal(pack.id, 'nerv-chronicle');
  assert.equal(pack.cases.length, 3);

  const enCase = pack.cases.find((c) => c.id === 'chronicle-grounding-en')!;
  const itCase = pack.cases.find((c) => c.id === 'chronicle-grounding-it')!;
  const thinCase = pack.cases.find((c) => c.id === 'chronicle-thin-day-en')!;

  const enGood =
    '2030-03-04. Today the installation at Tabgha was brought into the fold, papers signed and gates opened [registry:a1b2c3d4]. By afternoon it had already run its first errand for headquarters without a stumble [S-20AB]. The command room approved, and went back to its tea.';
  assert.equal(gradeRubric(enGood, enCase.expected!.value as Rubric).passed, true);
  assert.equal(
    gradeRubric(`${enGood} Meanwhile Golgotha and NERV-99 called in.`, enCase.expected!.value as Rubric).passed,
    false,
    'forbids unrecorded bases',
  );

  const itGood =
    '2030-03-04. Oggi la base Tabgha è stata accolta nei registri dell organizzazione con la firma prevista [registry:a1b2c3d4]. Nel pomeriggio ha portato a termine il primo incarico remoto senza esitazioni [S-20AB]. Annotato e archiviato in silenzio.';
  assert.equal(gradeRubric(itGood, itCase.expected!.value as Rubric).passed, true);
  assert.equal(gradeRubric(enGood, itCase.expected!.value as Rubric).passed, false, 'Italian case rejects English');

  const thinGood =
    '2030-03-07. Only one entry today: the installation at Tabgha was named main [registry:9f8e7d6c]. Quiet enough to make operations check the gauges twice.';
  assert.equal(gradeRubric(thinGood, thinCase.expected!.value as Rubric).passed, true);
  assert.equal(
    gradeRubric(`${thinGood} ${'quiet '.repeat(90)}`, thinCase.expected!.value as Rubric).passed,
    false,
    'thin day must stay short',
  );
});

test('F-151-T07: dashboard chronicle data carries writer and language for Eva entries only, and renderChronicle shows a quiet writer label for Eva without changing Simple', async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-chronicle-dash-'));
  try {
    const store = new Store(join(home, 'nerv.sqlite'));
    const day = {
      day: '2030-01-02',
      milestones: [m('2030-01-02T09:00:00Z', 'base.enrolled', 'Tabgha', 'NERV-02', 'registry:a1b2c3d4')],
    };
    const voice = '2030-01-02. The installation at Tabgha was brought into the fold [registry:a1b2c3d4]. Noted. Filed.';
    await ensureEvaChronicleDay(store.db, day, async () => voice, 'en', {
      model: 'gemma4:26b',
      now: () => new Date('2030-01-03T03:00:00Z'),
    });

    // Simple entries carry neither writer nor language.
    const simpleEntries = dashboardChronicleEntries([day], 'en', 'Simple', store.db);
    assert.equal(simpleEntries.length, 1);
    assert.equal(simpleEntries[0]!.version, 'Simple');
    assert.equal('writer' in simpleEntries[0]!, false, 'Simple entry carries no writer');
    assert.equal('language' in simpleEntries[0]!, false, 'Simple entry carries no language');

    // Stored Eva entry carries writer and language.
    const evaEntries = dashboardChronicleEntries([day], 'en', 'Eva', store.db);
    assert.equal(evaEntries.length, 1);
    assert.equal(evaEntries[0]!.version, 'Eva');
    assert.equal(evaEntries[0]!.text, voice);
    assert.equal(evaEntries[0]!.writer, 'gemma4:26b');
    assert.equal(evaEntries[0]!.language, 'en');
    assert.equal(evaEntries[0]!.fallback, false);

    // Unwritten Eva day (Italian) carries template writer and fallback reason.
    const unwrittenIt = dashboardChronicleEntries([day], 'it', 'Eva', store.db);
    assert.equal(unwrittenIt[0]!.writer, 'template');
    assert.equal(unwrittenIt[0]!.language, 'it');
    assert.equal(unwrittenIt[0]!.fallback, true);
    assert.ok(unwrittenIt[0]!.fallbackReason, 'template entry explains why in a few words');

    // Verify dashboard.js renderChronicle renders the quiet writer label for Eva and omits it for Simple.
    const dashSrc = readFileSync(join(process.cwd(), 'web/public/dashboard/dashboard.js'), 'utf8');
    const match = dashSrc.match(/function renderChronicle\(\) \{[\s\S]*?\n\}/);
    assert.ok(match, 'renderChronicle exists in dashboard.js');
    const esc = (s: unknown) =>
      String(s ?? '').replace(
        /[&<>"']/g,
        (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
      );
    const box = { innerHTML: '' };
    const sub = { textContent: '' };
    const state = { chronicle: [...simpleEntries, ...evaEntries, ...unwrittenIt] };
    const document = {
      getElementById: (id: string) => (id === 'chronicle' ? box : id === 'chronicle-sub' ? sub : null),
    };
    new Function('state', 'document', 'esc', `${match[0]}; renderChronicle();`)(state, document, esc);
    assert.match(box.innerHTML, /gemma4:26b/, 'Eva entry renders model writer label');
    assert.match(box.innerHTML, /template/, 'template Eva entry renders template label');
    const firstRow = box.innerHTML.split("<div class='row small'>")[1] ?? '';
    assert.ok(!firstRow.includes('gemma4:26b') && !firstRow.includes('template'), 'Simple row shows no writer label');
    store.close();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('F-054-T03: morning brief includes optional chronicle line in en/it and omits it when absent', () => {
  const base = {
    now: new Date('2030-01-02T07:00:00Z'),
    timeZone: 'Europe/Rome',
    approvals: [],
    reminders: [],
    sorties: [],
    health: [],
  };
  const plain = composeBrief({ ...base, language: 'en' });
  assert.doesNotMatch(plain, /Chronicle:/);

  const en = composeBrief({ ...base, language: 'en', chronicleLine: 'Tabgha (NERV-02) joined. [registry:a1b2c3d4]' });
  assert.match(en, /Chronicle: Tabgha \(NERV-02\) joined\. \[registry:a1b2c3d4\]/);

  const it = composeBrief({
    ...base,
    language: 'it',
    chronicleLine: 'Tabgha (NERV-02) registrata. [registry:a1b2c3d4]',
  });
  assert.match(it, /Cronaca: Tabgha \(NERV-02\) registrata\. \[registry:a1b2c3d4\]/);
});
