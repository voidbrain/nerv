// F-162-T01: language setting through config.ts, CLI (`nerv config get|set language`), and HTTP API
// (`GET/PUT /api/settings/language` + live `GET /api/status`). Neutral invented home directory only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readConfig, setLanguage, validateLanguage } from '../src/config.ts';
import { Runtime } from '../src/runtime.ts';
import { makeServer } from '../src/server.ts';

const cliIn =
  (home: string) =>
  (...args: string[]) =>
    new Promise<{ status: number; stdout: string; stderr: string }>((done) =>
      execFile(
        process.execPath,
        ['src/cli.ts', ...args],
        { env: { ...process.env, NERV_HOME: home, NERV_PORT: '9' }, encoding: 'utf8' },
        (err, stdout, stderr) => done({ status: err ? Number(err.code ?? 1) : 0, stdout, stderr }),
      ),
    );

test('F-162-T01: validateLanguage and setLanguage persist it/en, preserve other config keys, and refuse invalid input', () => {
  assert.equal(validateLanguage('it'), 'it');
  assert.equal(validateLanguage('en'), 'en');
  for (const bad of ['fr', 'IT', '', null, 42]) {
    assert.throws(() => validateLanguage(bad), /Invalid language: use it or en/);
  }

  const home = mkdtempSync(join(tmpdir(), 'nerv-lang-cfg-'));
  try {
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({ port: 4317, language: 'en', timeZone: 'Europe/Rome', base: { id: 'NERV-01', name: 'Test' } }),
    );
    const res = setLanguage(home, 'it');
    assert.deepEqual(res, { previous: 'en', now: 'it' });
    assert.equal(readConfig(home).language, 'it');
    assert.equal(readConfig(home).base.name, 'Test', 'other config fields preserved');

    const snapshot = readFileSync(join(home, 'config.json'), 'utf8');
    assert.throws(() => setLanguage(home, 'de'), /Invalid language: use it or en/);
    assert.equal(readFileSync(join(home, 'config.json'), 'utf8'), snapshot, 'invalid language writes nothing');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test(
  'F-162-T01: CLI nerv config get|set language reads, writes, and refuses bad keys or values',
  { timeout: 30000 },
  async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-lang-cli-'));
    const cli = cliIn(home);
    try {
      assert.equal((await cli('init', '--no-model-setup')).status, 0);
      const before = await cli('config', 'get', 'language');
      assert.equal(before.status, 0, before.stderr);
      assert.equal(before.stdout.trim(), 'en');

      const setIt = await cli('config', 'set', 'language', 'it');
      assert.equal(setIt.status, 0, setIt.stderr);
      assert.match(setIt.stdout, /it/i);
      assert.equal(readConfig(home).language, 'it');

      const after = await cli('config', 'get', 'language');
      assert.equal(after.status, 0);
      assert.equal(after.stdout.trim(), 'it');

      const badVal = await cli('config', 'set', 'language', 'fr');
      assert.notEqual(badVal.status, 0);
      assert.match(badVal.stderr, /Invalid language: use it or en/);
      assert.equal(readConfig(home).language, 'it', 'bad value does not overwrite config');

      const badKey = await cli('config', 'set', 'unknown', 'it');
      assert.notEqual(badKey.status, 0);
      assert.match(badKey.stderr, /Usage: config/);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
);

test(
  'F-162-T01: GET/PUT /api/settings/language validates, persists to config.json, and updates GET /api/status live',
  { timeout: 30000 },
  async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-lang-api-'));
    writeFileSync(join(home, 'config.json'), JSON.stringify({ language: 'en' }));
    const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
    const token = 'l'.repeat(32);
    const server = makeServer(runtime, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise<void>((d) => server.listen(0, '127.0.0.1', d));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
    try {
      await runtime.ready();
      assert.equal((await fetch(base + '/api/settings/language')).status, 401);
      assert.equal(
        (
          await fetch(base + '/api/settings/language', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ language: 'it' }),
          })
        ).status,
        401,
      );

      const initial = (await (await fetch(base + '/api/settings/language', { headers })).json()) as {
        language: string;
      };
      assert.deepEqual(initial, { language: 'en' });

      for (const bad of [{ language: 'es' }, { language: 'it', extra: true }, {}]) {
        const badRes = await fetch(base + '/api/settings/language', {
          method: 'PUT',
          headers,
          body: JSON.stringify(bad),
        });
        assert.equal(badRes.status, 400);
      }

      const updated = await fetch(base + '/api/settings/language', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ language: 'it' }),
      });
      assert.equal(updated.status, 200);
      assert.deepEqual(await updated.json(), { ok: true, language: 'it' });
      assert.equal(readConfig(home).language, 'it');

      const status = (await (await fetch(base + '/api/status', { headers })).json()) as { language: string };
      assert.equal(status.language, 'it', '/api/status reflects updated language without restart');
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
