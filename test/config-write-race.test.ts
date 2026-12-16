// B-422-T01: config.json is changed by more than one NERV process (the service, its child processes, a CLI command),
// each reading the file, changing one key and writing it whole. Two such saves that overlap must both survive. Process A
// is held between its read and its write (its fs.writeFileSync waits for B, at most 2 s); process B saves another key
// meanwhile. Without one lock around every read-modify-write, A's write carries the copy it read and B's key is lost.
// Invented data only.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { initialize, setLanguage } from '../src/config.ts';

const roots: string[] = [];
after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

const CONFIG = new URL('../src/config.ts', import.meta.url).href;

/** A child process running `body` (an ES module) with `home` and the two signal files in scope. */
function child(body: string, home: string, signals: { read: string; saved: string }): Promise<string> {
  const script = `const home = ${JSON.stringify(home)}; const signals = ${JSON.stringify(signals)};\n${body}`;
  return new Promise((done, fail) => {
    const p = spawn(process.execPath, ['--no-warnings', '--input-type=module', '-e', script], { stdio: 'pipe' });
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('error', fail);
    p.on('exit', (code) => (code === 0 ? done(err) : fail(new Error(`child exited ${code}: ${err}`))));
  });
}

// A: sets the time zone, but waits between reading config.json and writing it until B says it saved (2 s at most).
const HELD = `
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const real = fs.writeFileSync;
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
fs.writeFileSync = (path, ...rest) => {
  if (String(path).endsWith('config.json')) {
    fs.writeFileSync = real;
    syncBuiltinESMExports();
    real(signals.read, 'read');
    for (let i = 0; i < 80 && !fs.existsSync(signals.saved); i++) sleep(25);
  }
  return real(path, ...rest);
};
syncBuiltinESMExports();
const { setTimeZone } = await import(${JSON.stringify(CONFIG)});
setTimeZone(home, 'Asia/Tokyo');
`;
// B: once A has read config.json, sets the language and says so.
const OTHER = `
import { existsSync, writeFileSync } from 'node:fs';
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
for (let i = 0; i < 400 && !existsSync(signals.read); i++) sleep(25);
if (!existsSync(signals.read)) throw new Error('A never read config.json');
const { setLanguage } = await import(${JSON.stringify(CONFIG)});
setLanguage(home, 'it');
writeFileSync(signals.saved, 'saved');
`;

describe('B-422-T01 config.json saves from two processes', () => {
  it('two overlapping saves of different keys both survive', { timeout: 30_000 }, async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-config-race-'));
    roots.push(home);
    initialize(home);
    const before = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')) as Record<string, unknown>;
    assert.notEqual(before.language, 'it');
    const signals = { read: join(home, 'a-read'), saved: join(home, 'b-saved') };
    await Promise.all([child(HELD, home, signals), child(OTHER, home, signals)]);
    assert.ok(existsSync(signals.saved), 'B saved');
    const after = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')) as Record<string, unknown>;
    assert.equal(after.timeZone, 'Asia/Tokyo', "A's key");
    assert.equal(after.language, 'it', "B's key, saved while A was between its read and its write");
  });
});

// B-422-T01 review (#1836): the lock left by a process that stopped, the wait's bound, and a crash mid-write.
describe('B-422-T01 config.json lock and write, after review', () => {
  const fresh = () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-config-lock-'));
    roots.push(home);
    initialize(home);
    return home;
  };
  const read = (home: string) => JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')) as Record<string, unknown>;
  const lock = (home: string) => join(home, 'config.json.lock');

  it('a lock whose process is gone is taken over at once', () => {
    const home = fresh();
    const dead = spawnSync(process.execPath, ['-e', '']).pid!;
    writeFileSync(lock(home), String(dead));
    const start = Date.now();
    setLanguage(home, 'it');
    assert.ok(Date.now() - start < 1000, 'no wait for a dead holder');
    assert.equal(read(home).language, 'it');
    assert.equal(existsSync(lock(home)), false);
  });

  it('a lock older than any save is taken over, even when its process id is in use', () => {
    const home = fresh();
    writeFileSync(lock(home), String(process.pid));
    const old = new Date(Date.now() - 120_000);
    utimesSync(lock(home), old, old);
    setLanguage(home, 'it');
    assert.equal(read(home).language, 'it');
  });

  it('a live holder makes a save give up after a short wait, writing nothing and leaving its lock', () => {
    const home = fresh();
    writeFileSync(lock(home), String(process.pid));
    const start = Date.now();
    assert.throws(() => setLanguage(home, 'it'), /another NERV process/);
    assert.ok(Date.now() - start < 5000, `gave up after ${Date.now() - start} ms`);
    assert.equal(read(home).language, 'en');
    assert.equal(readFileSync(lock(home), 'utf8'), String(process.pid), "the holder's lock stays");
  });

  it('a process that dies in the middle of writing leaves config.json whole, and the next save works', async () => {
    const home = fresh();
    const before = readFileSync(join(home, 'config.json'), 'utf8');
    const crash = `
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const real = fs.writeFileSync;
fs.writeFileSync = (path, data, ...rest) => {
  if (String(path).endsWith('config.json')) {
    real(path, String(data).slice(0, 10), ...rest);
    process.exit(3);
  }
  return real(path, data, ...rest);
};
syncBuiltinESMExports();
const { setTimeZone } = await import(${JSON.stringify(CONFIG)});
setTimeZone(${JSON.stringify(home)}, 'Asia/Tokyo');
`;
    const r = spawnSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', crash]);
    assert.equal(r.status, 3, String(r.stderr));
    assert.equal(readFileSync(join(home, 'config.json'), 'utf8'), before, 'config.json as it was');
    setLanguage(home, 'it');
    assert.equal(read(home).language, 'it');
    assert.equal(read(home).timeZone, 'Europe/Rome');
  });
});
