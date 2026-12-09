// F-110-T04: the fallback time zone and the Telegram freshness window are settings, saved through the same validated
// interface as the brief time (PUT /api/settings/schedule) and read by the running service without a restart.
// Neutral invented home directory only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readConfig, setChannelFresh, setTimeZone } from '../src/config.ts';
import { Runtime } from '../src/runtime.ts';
import { makeServer } from '../src/server.ts';

const CONFIG = { port: 4317, language: 'en', timeZone: 'Europe/Rome', base: { id: 'NERV-01', name: 'Test' } };

test('F-110-T04: setTimeZone and setChannelFresh persist valid values, keep other fields and refuse invalid ones', () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-sched-cfg-'));
  try {
    writeFileSync(join(home, 'config.json'), JSON.stringify(CONFIG));
    assert.deepEqual(setTimeZone(home, 'America/New_York'), { previous: 'Europe/Rome', now: 'America/New_York' });
    assert.equal(readConfig(home).timeZone, 'America/New_York');
    assert.deepEqual(setChannelFresh(home, 120), { previous: 90, now: 120 });
    assert.equal(readConfig(home).channelFreshSeconds, 120);
    assert.equal(readConfig(home).base.name, 'Test', 'other config fields preserved');

    const snapshot = readFileSync(join(home, 'config.json'), 'utf8');
    for (const bad of ['Mars/Olympus', '', 42, null])
      assert.throws(() => setTimeZone(home, bad), /Invalid IANA timezone/);
    for (const bad of [29, 3601, 90.5, '90', null])
      assert.throws(() => setChannelFresh(home, bad), /Telegram freshness is a whole number of seconds, 30 to 3600/);
    assert.equal(readFileSync(join(home, 'config.json'), 'utf8'), snapshot, 'an invalid value writes nothing');

    writeFileSync(join(home, 'config.json'), JSON.stringify({ ...CONFIG, channelFreshSeconds: 5 }));
    assert.throws(() => readConfig(home), /Telegram freshness is a whole number of seconds, 30 to 3600/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test(
  'F-110-T04 join: PUT /api/settings/schedule saves the time zone and the Telegram window; the running service reads both',
  { timeout: 30000 },
  async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-sched-api-'));
    writeFileSync(join(home, 'config.json'), JSON.stringify(CONFIG));
    const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
    const token = 's'.repeat(32);
    const server = makeServer(runtime, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise<void>((d) => server.listen(0, '127.0.0.1', d));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
    const put = (body: unknown) =>
      fetch(base + '/api/settings/schedule', { method: 'PUT', headers, body: JSON.stringify(body) });
    try {
      await runtime.ready();
      assert.deepEqual(await (await fetch(base + '/api/settings/schedule', { headers })).json(), {
        brief: 'off',
        timeZone: 'Europe/Rome',
        channelFreshSeconds: 90,
      });
      assert.equal(runtime.channelFreshMs(), 90_000);

      for (const bad of [
        { timeZone: 'Mars/Olympus' },
        { channelFreshSeconds: 10 },
        { channelFreshSeconds: '120' },
        { brief: '07:30', extra: true },
        {},
      ])
        assert.equal((await put(bad)).status, 400, JSON.stringify(bad));
      assert.deepEqual(readConfig(home).timeZone, 'Europe/Rome', 'a refused request changes nothing');

      const saved = await put({ brief: '07:30', timeZone: 'Asia/Tokyo', channelFreshSeconds: 120 });
      assert.equal(saved.status, 200);
      assert.deepEqual(await saved.json(), {
        ok: true,
        brief: '07:30',
        timeZone: 'Asia/Tokyo',
        channelFreshSeconds: 120,
      });
      assert.equal(runtime.scheduleSettings().timeZone, 'Asia/Tokyo', 'read without a restart');
      assert.equal(runtime.channelFreshMs(), 120_000, 'read without a restart');

      const one = await put({ timeZone: 'Europe/Rome' });
      assert.equal(one.status, 200);
      assert.equal((await one.json()).brief, '07:30', 'a field left out keeps its value');
    } finally {
      await new Promise((d) => {
        server.close(d);
        server.closeAllConnections();
      });
      await runtime.close();
      rmSync(home, { recursive: true, force: true });
    }
  },
);
