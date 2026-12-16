// F-146-T02: weather.forecast, a read tool with network (docs/decisions/weather-source.md). Every test injects the
// fetch: no real network call. Invented spot and forecast.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../src/store.ts';
import { execute, toolDocs } from '../src/executors.ts';
import { builtinPackRegistry } from '../src/packs.ts';
import { compactToolCatalogue } from '../src/tool-index.ts';
import { WeatherForecast } from '../src/weather.ts';
import { setModuleOn } from '../src/modules.ts';
import { readConfig } from '../src/config.ts';

const NOW = new Date('2030-03-01T09:00:00.000Z');
const answer = {
  daily: {
    time: ['2030-03-02'],
    wind_speed_10m_max: [12.4],
    wind_gusts_10m_max: [25.1],
    precipitation_probability_max: [10],
    temperature_2m_max: [8.2],
  },
};
const fakeFetch = (urls: string[], ok = true) =>
  (async (url: string | URL) => {
    urls.push(String(url));
    if (!ok) throw new TypeError('fetch failed');
    return new Response(JSON.stringify(answer), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;

async function withStore(
  config: Record<string, unknown>,
  fn: (store: Store, urls: string[]) => Promise<void>,
  ok = true,
) {
  const home = mkdtempSync(join(tmpdir(), 'nerv-f146-'));
  writeFileSync(join(home, 'config.json'), JSON.stringify({ timeZone: 'UTC', ...config }));
  const store = new Store(':memory:', undefined, { home });
  const urls: string[] = [];
  store.weather = new WeatherForecast({ fetch: fakeFetch(urls, ok), now: () => NOW });
  try {
    await fn(store, urls);
  } finally {
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
}

test('F-146-T02: the tool index offers weather.forecast only once the owner turns the weather module on', async () => {
  const off = compactToolCatalogue(builtinPackRegistry.filterToolDocs(toolDocs, undefined), []);
  assert.ok(!off.index.some((e) => e.tools.includes('weather.forecast')), 'hidden by default');
  const on = compactToolCatalogue(builtinPackRegistry.filterToolDocs(toolDocs, { weather: true }), []);
  const entry = on.index.find((e) => e.tools.includes('weather.forecast'));
  assert.equal(entry?.subject, 'weather');
  assert.equal(toolDocs.find((d) => d.name === 'weather.forecast')?.effect, 'read');

  await withStore({ packs: { weather: true } }, async (store) => {
    const read = (await execute(store, 'tools.read', { subject: 'weather' })) as { tools: { name: string }[] };
    assert.deepEqual(
      read.tools.map((t) => t.name),
      ['weather.forecast'],
    );
  });
  await withStore({}, async (store) => {
    const read = (await execute(store, 'tools.read', { subject: 'weather' })) as { tools: { name: string }[] };
    assert.deepEqual(read.tools, [], 'tools.read shows nothing while it is off');
  });
});

test('F-146-T02: a forecast for a spot and day, in the decision wording, cached for the same spot and day', async () => {
  await withStore({ packs: { weather: true }, language: 'it' }, async (store, urls) => {
    const r = (await execute(store, 'weather.forecast', { lat: 45.4321, lon: 12.3456, date: '2030-03-02' })) as {
      available: boolean;
      line: string;
      wind: number;
      gusts: number;
      rain: number;
      temperature: number;
      source: string;
    };
    assert.equal(r.available, true);
    assert.deepEqual([r.wind, r.gusts, r.rain, r.temperature], [12, 25, 10, 8]);
    assert.equal(r.line, 'vento 12 km/h, raffiche 25 km/h, pioggia 10 %, temperatura 8 °C');
    assert.match(r.source, /Open-Meteo\.com, CC BY 4\.0/);
    assert.equal(urls.length, 1);
    assert.match(urls[0]!, /^https:\/\/api\.open-meteo\.com\/v1\/forecast\?/);
    assert.match(urls[0]!, /latitude=45\.43&longitude=12\.35/, 'coordinates rounded to 2 decimals');
    // The same spot (same rounded point) and day: from the cache, no second call.
    await execute(store, 'weather.forecast', { lat: 45.4339, lon: 12.3451, date: '2030-03-02' });
    assert.equal(urls.length, 1);
  });
  await withStore({ packs: { weather: true } }, async (store) => {
    const r = (await execute(store, 'weather.forecast', { lat: 45.43, lon: 12.35, date: '2030-03-02' })) as {
      line: string;
    };
    assert.equal(r.line, 'wind 12 km/h, gusts 25 km/h, rain 10 %, temperature 8 °C');
  });
});

test('F-146-T02: refuses bad coordinates and a day out of range; a source that is down says so, never a guess', async () => {
  await withStore({ packs: { weather: true } }, async (store, urls) => {
    for (const args of [
      { lat: 91, lon: 0, date: '2030-03-02' },
      { lat: 0, lon: -181, date: '2030-03-02' },
      { lat: Number.NaN, lon: 0, date: '2030-03-02' },
      { lat: '45', lon: 12, date: '2030-03-02' },
      { lat: 45, lon: 12, date: '2030-03-17' },
      { lat: 45, lon: 12, date: '2030-02-28' },
      { lat: 45, lon: 12, date: 'tomorrow' },
      { lat: 45, lon: 12, date: '2030-03-02', place: 'x' },
    ]) {
      await assert.rejects(async () => execute(store, 'weather.forecast', args), Error, JSON.stringify(args));
    }
    assert.equal(urls.length, 0, 'nothing is sent for a refused request');
  });
  await withStore(
    { packs: { weather: true }, language: 'it' },
    async (store) => {
      const r = (await execute(store, 'weather.forecast', { lat: 45, lon: 12, date: '2030-03-16' })) as {
        available: boolean;
        line: string;
      };
      assert.deepEqual(r, { ...r, available: false, line: 'meteo non disponibile' });
    },
    false,
  );
});

test('F-146-T02: nerv modules on weather turns the pack on in config.json; off turns it off again', async () => {
  await withStore({}, async (store) => {
    const home = store.home!;
    assert.equal(setModuleOn(home, 'weather', true).on, true);
    assert.deepEqual(readConfig(home).packs, { weather: true });
    assert.equal(setModuleOn(home, 'weather', false).on, false);
    assert.deepEqual(readConfig(home).packs, { weather: false });
  });
});
