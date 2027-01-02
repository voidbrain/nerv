// F-130-T03: the workspace Settings section reads and writes the same API data as the old dashboard's live.js. The
// join test serves the policy, schedule, devices and pairing APIs from a real server over a throwaway store.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import {
  commonWrite,
  settingSources,
  DEFAULT_SCHEDULE,
  deviceLine,
  pairingRefusal,
  pairingView,
  qrPath,
  settingsModel,
  settingsProblem,
  settingsRebase,
  settingsToSend,
  settingsWrites,
  SETTINGS_WORDS,
} from '../src/settings-view.ts';

test('F-130-T03: the default schedule and the form model match live.js', () => {
  const live = readFileSync('web/public/dashboard/live.js', 'utf8');
  const literal = /const DEFAULT_SCHEDULE = (\{[^}]+\});/.exec(live)![1]!;
  assert.deepEqual(new Function(`return ${literal};`)(), { ...DEFAULT_SCHEDULE });
  assert.deepEqual(settingsModel(null, null), {
    enabled: false,
    mode: 'apply',
    checkHour: 20,
    applyHour: 3,
    quietFrom: 8,
    quietUntil: 23,
    briefEnabled: true,
    briefAt: '08:00',
    timeZone: 'Europe/Rome',
    channelFreshSeconds: 90, // F-130-T38: editable again
  });
  const model = settingsModel(
    { policy: { enabled: true, schedule: { mode: 'notify', checkHour: 6 }, channels: ['main'], targets: ['nerv'] } },
    { brief: 'off', timeZone: 'Europe/London', channelFreshSeconds: 120 },
  );
  assert.deepEqual(
    [model.enabled, model.mode, model.checkHour, model.applyHour, model.briefEnabled, model.briefAt, model.timeZone],
    [true, 'notify', 6, 3, false, '08:00', 'Europe/London'],
  );
  // Apply keeps the policy's channels and targets and turns a disabled brief into "off", as live.js sends them.
  assert.deepEqual(settingsWrites(model, { policy: { channels: ['main'], targets: ['nerv'] } }), {
    policy: {
      enabled: true,
      channels: ['main'],
      targets: ['nerv'],
      schedule: { mode: 'notify', checkHour: 6, applyHour: 3, quietFrom: 8, quietUntil: 23 },
    },
    // F-130-T38: the zone and the freshness go with it, as live.js sends them.
    schedule: { brief: 'off', timeZone: 'Europe/London', channelFreshSeconds: 120 },
  });
  assert.equal(settingsProblem(model, 'en'), '');
  assert.equal(
    settingsProblem({ ...model, timeZone: 'Europe/Nowhere' }, 'en'),
    'Not saved: Europe/Nowhere is not a time zone name, such as Europe/Rome.',
  );
  for (const seconds of [29, 3601, 90.5, Number.NaN])
    assert.equal(
      settingsProblem({ ...model, channelFreshSeconds: seconds }, 'it'),
      'Non salvato: la freschezza di Telegram va da 30 a 3600 secondi.',
    );
});

test('F-130-T38: only what the owner changed is sent, over what is saved now; a value changed elsewhere meanwhile is named', () => {
  const policy = { policy: { enabled: true, channels: ['main'], targets: ['nerv'] } };
  const read = settingsModel(policy, { brief: '07:30', timeZone: 'Europe/Rome', channelFreshSeconds: 90 });
  const elsewhere = { ...read, timeZone: 'Europe/Paris', applyHour: 4 };

  const hour = settingsRebase({ ...read, checkHour: 6 }, read, elsewhere);
  assert.deepEqual(hour, { draft: { ...elsewhere, checkHour: 6 }, clash: [] });
  const sent = settingsToSend(hour.draft, elsewhere, policy);
  assert.equal(sent.schedule, null, 'the zone was not touched');
  assert.deepEqual(sent.policy, {
    ...policy.policy,
    schedule: { mode: 'apply', checkHour: 6, applyHour: 4, quietFrom: 8, quietUntil: 23 },
  });
  assert.deepEqual(settingsToSend({ ...read, channelFreshSeconds: 120 }, read, policy), {
    policy: null,
    schedule: { channelFreshSeconds: 120 },
  });
  assert.deepEqual(settingsToSend(read, read, policy), { policy: null, schedule: null });

  // Both changed the zone: the owner's stays in the form and is named; the same new value is no clash.
  const mine = { ...read, timeZone: 'Europe/Lisbon' };
  assert.deepEqual(settingsRebase(mine, read, elsewhere), {
    draft: { ...elsewhere, timeZone: 'Europe/Lisbon' },
    clash: ['timeZone'],
  });
  assert.deepEqual(settingsRebase({ ...read, timeZone: 'Europe/Paris' }, read, elsewhere).clash, []);
  // The brief is one value: a new time here and "off" elsewhere clash.
  assert.deepEqual(settingsRebase({ ...read, briefAt: '09:00' }, read, { ...read, briefEnabled: false }), {
    draft: { ...read, briefAt: '09:00' },
    clash: ['brief'],
  });
});

test('F-130-T03: device lines, the QR path and the pairing block read as live.js shows them, in English and Italian', () => {
  const day = Date.UTC(2030, 0, 10, 12);
  const device = { created: day - 9 * 86_400_000, lastUse: day - 90 * 60_000, expires: day + 80 * 86_400_000 };
  assert.equal(deviceLine(device, 'en', day), 'paired 1 Jan 2030 · last used 2 h ago · lapses 31 Mar 2030');
  assert.equal(deviceLine(device, 'it', day), 'associato il 1 gen 2030 · ultimo uso 2 h fa · scade il 31 mar 2030');
  assert.deepEqual(qrPath(['10', '01']), { size: 10, d: 'M4 4h1v1h-1zM5 5h1v1h-1z' });
  assert.equal(qrPath(['10', '0']), null);
  assert.equal(qrPath('10'), null);
  const code = pairingView(
    {
      code: 'ABCD-1234',
      expiresAt: day,
      link: 'http://127.0.0.1:4317/#pair=x',
      qr: ['1'],
      phoneHint: 'Set phone.url.',
    },
    '127.0.0.1',
    'en',
  );
  assert.equal(code.kind, 'code');
  if (code.kind === 'code') {
    assert.equal(code.code, 'ABCD-1234');
    assert.deepEqual(code.hint, {
      tone: 'warn',
      text: 'The QR opens 127.0.0.1:4317, which a phone cannot open. Set phone.url.',
    });
  }
  const tailnet = pairingView(
    { code: 'X', expiresAt: day, link: 'https://mac.example.ts.net/#pair=x', qrError: 'too long' },
    'localhost',
    'en',
  );
  assert.ok(tailnet.kind === 'code' && tailnet.qrNote === 'No QR: too long' && tailnet.hint?.tone === 'muted');
  assert.deepEqual(pairingView({ expired: true }, 'x', 'it').kind, 'expired');
  assert.match(pairingRefusal(403, 'Forbidden', 'en'), /^A paired device cannot pair others/);
  assert.equal(pairingRefusal(429, 'Too many', 'en'), 'Too many');
});

test('F-130-T03 join: the policy, schedule, devices and pairing APIs give the form, the device list and the pairing block', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-settings-'));
  const store = new Store(join(dir, 'nerv.sqlite'));
  const token = 's'.repeat(32);
  const server = makeServer(store, token, {
    sessionFile: join(dir, 'sessions.json'),
    deviceFile: join(dir, 'devices.json'),
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/`;
    const call = async (path: string, init: RequestInit = {}) =>
      (
        await fetch(base + path, {
          ...init,
          headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        })
      ).json();
    const model = settingsModel(await call('update/policy'), await call('settings/schedule'));
    assert.equal(model.briefAt, '08:00');
    const pairing = pairingView(
      await call('device/codes', { method: 'POST', body: JSON.stringify({ base: 'https://mac.example.ts.net' }) }),
      'mac.example.ts.net',
      'en',
    );
    assert.equal(pairing.kind, 'code');
    if (pairing.kind === 'code') {
      assert.match(pairing.code, /\S/);
      assert.ok(pairing.qr, 'the server sends QR rows the view can draw');
      assert.equal(pairing.hint, null);
    }
    // F-130-T59: the signed-in browsers are listed beside the paired devices.
    assert.deepEqual(await call('devices'), { devices: [], browsers: [] });
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('F-110-T05/T09: settings are marked common or this base (overridden), and clear uses Bricks', () => {
  const view = {
    main: false,
    settings: {
      'updatePolicy.schedule': { value: {}, from: 'common', issuer: 'NERV-01', seq: 3 },
      'brief.at': { value: '07:30', from: 'base' },
      timeZone: { value: 'Europe/Rome', from: 'common', issuer: 'NERV-04', seq: 2, revokedIssuer: true },
    },
  };
  assert.deepEqual(settingSources(view, 'en'), [
    {
      key: 'updatePolicy.schedule',
      label: 'Update schedule',
      text: 'Update schedule: common · NERV-01 · seq 3',
      overridden: false,
    },
    { key: 'brief.at', label: 'Daily brief', text: 'Daily brief: this base', overridden: true },
    {
      key: 'timeZone',
      label: 'Time zone',
      text: 'Time zone: common · from revoked base NERV-04 · seq 2',
      overridden: false,
    },
  ]);
  assert.deepEqual(
    settingSources(view, 'it').map((s) => [s.key, s.text, s.overridden]),
    [
      ['updatePolicy.schedule', 'Orario aggiornamenti: comune · NERV-01 · seq 3', false],
      ['brief.at', 'Riepilogo quotidiano: questa base', true],
      ['timeZone', 'Fuso orario: comune · da base revocata NERV-04 · seq 2', false],
    ],
  );
  assert.deepEqual(settingSources(null, 'en'), []);
  assert.equal(SETTINGS_WORDS.en.cleared('Time zone'), 'Time zone: this base has no value of its own any more.');
  assert.equal(SETTINGS_WORDS.it.cleared('Fuso orario'), 'Fuso orario: questa base non ha più un valore proprio.');
  const i18n = readFileSync('web/src/i18n.ts', 'utf8');
  assert.equal(i18n.match(/\bstUseCommon:/g)?.length, 2, 'stUseCommon defined in both Italian and English');
  const panel = readFileSync('web/src/settings-panel.ts', 'utf8');
  assert.match(panel, /<bx-button[\s\S]*data-clear-override/);
  const schedule = { mode: 'apply', checkHour: 20, applyHour: 3, quietFrom: 8, quietUntil: 23 };
  assert.deepEqual(commonWrite({ policy: { enabled: true, schedule }, schedule: { brief: 'off' } }), {
    values: { 'updatePolicy.schedule': schedule, 'brief.at': 'off' },
  });
});
