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
    // By the clock: a busy Mac makes each wait longer, and B gives up after 3 s.
    for (const until = Date.now() + 2000; Date.now() < until && !fs.existsSync(signals.saved);) sleep(25);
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

// B-557: while another process is deleting config.json.lock, Windows answers an open of it with EPERM, EACCES or EBUSY,
// not EEXIST. The child reports `platform` and its first `times` opens of the lock fail with `code`.
describe('B-557 config.json.lock refused while another process deletes it', () => {
  const save = (platform: string, code: string, times: number) => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-config-denied-'));
    roots.push(home);
    initialize(home);
    const script = `
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const { setLanguage } = await import(${JSON.stringify(CONFIG)});
Object.defineProperty(process, 'platform', { value: ${JSON.stringify(platform)} });
const real = fs.openSync;
let opens = 0;
fs.openSync = (path, ...rest) => {
  if (String(path).endsWith('config.json.lock') && ++opens <= ${times})
    throw Object.assign(new Error('${code}: injected'), { code: '${code}' });
  return real(path, ...rest);
};
syncBuiltinESMExports();
const start = Date.now();
let error = null;
try {
  setLanguage(${JSON.stringify(home)}, 'it');
} catch (e) {
  error = e.code ?? e.message;
}
console.log(JSON.stringify({ error, opens, ms: Date.now() - start }));
`;
    const r = spawnSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', script], {
      encoding: 'utf8',
      timeout: 20_000,
    });
    assert.equal(r.status, 0, r.stderr);
    const config = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')) as Record<string, unknown>;
    return {
      ...(JSON.parse(r.stdout) as { error: string | null; opens: number; ms: number }),
      language: config.language,
    };
  };

  for (const code of ['EPERM', 'EACCES', 'EBUSY'])
    it(`on Windows a save waits for the lock after ${code}`, () => {
      const r = save('win32', code, 3);
      assert.equal(r.error, null);
      assert.equal(r.opens, 4);
      assert.equal(r.language, 'it');
    });

  it('on Windows a refusal that lasts ends the wait with the original error, writing nothing', () => {
    const r = save('win32', 'EPERM', 1e9);
    assert.equal(r.error, 'EPERM');
    assert.ok(r.ms >= 2900 && r.ms < 10_000, `gave up after ${r.ms} ms`);
    assert.equal(r.language, 'en');
  });

  for (const platform of ['darwin', 'linux'])
    it(`on ${platform} EPERM stays an error at once`, () => {
      const r = save(platform, 'EPERM', 1e9);
      assert.equal(r.error, 'EPERM');
      assert.equal(r.opens, 1);
      assert.equal(r.language, 'en');
    });
});

// B-557-T02: Windows also refuses the delete or the move of a lock another process has open for a moment. `patch` makes
// those calls fail in the child, `change` is the save it runs.
describe('B-557-T02 config.json.lock whose release or takeover is refused', () => {
  const lockOf = (home: string) => join(home, 'config.json.lock');
  const run = (patch: string, { change = '(c) => ({ ...c, language: "it" })', stale = false } = {}) => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-config-release-'));
    roots.push(home);
    initialize(home);
    if (stale) {
      writeFileSync(lockOf(home), String(process.pid));
      const old = new Date(Date.now() - 120_000);
      utimesSync(lockOf(home), old, old);
    }
    const script = `
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const { updateConfig } = await import(${JSON.stringify(CONFIG)});
const { openSync, rmSync, renameSync } = fs;
const refuse = () => {
  throw Object.assign(new Error('EPERM: injected'), { code: 'EPERM' });
};
let opens = 0;
let refused = 0;
fs.openSync = (path, ...rest) => {
  if (String(path).endsWith('config.json.lock')) opens++;
  return openSync(path, ...rest);
};
${patch}
syncBuiltinESMExports();
const start = Date.now();
let error = null;
try {
  updateConfig(${JSON.stringify(home)}, ${change});
} catch (e) {
  error = e.message;
}
console.log(JSON.stringify({ error, opens, refused, ms: Date.now() - start }));
`;
    const r = spawnSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', script], {
      encoding: 'utf8',
      timeout: 15_000,
    });
    assert.equal(r.status, 0, r.stderr || 'the save never ended');
    const config = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')) as Record<string, unknown>;
    const out = JSON.parse(r.stdout) as { error: string | null; opens: number; refused: number; ms: number };
    return { ...out, home, language: config.language };
  };
  /** The first `times` deletes of the lock (`.lock`) or of a stale lock moved aside (`.stale-`) are refused. */
  const refuseDelete = (part: string, times: number) =>
    `fs.rmSync = (path, ...rest) => (String(path).includes(${JSON.stringify(part)}) && refused < ${times} ? (refused++, refuse()) : rmSync(path, ...rest));`;

  it('a delete refused for a moment is tried again: the save succeeds and no lock stays', () => {
    const r = run(refuseDelete('config.json.lock', 2));
    assert.equal(r.error, null);
    assert.equal(r.refused, 2);
    assert.equal(r.language, 'it');
    assert.equal(existsSync(lockOf(r.home)), false);
  });

  it('a delete refused for good does not report the written save as failed; the lock left is taken over once stale', () => {
    const r = run(refuseDelete('config.json.lock', 1e9));
    assert.equal(r.error, null);
    assert.equal(r.language, 'it');
    assert.ok(existsSync(lockOf(r.home)));
    const old = new Date(Date.now() - 120_000);
    utimesSync(lockOf(r.home), old, old);
    setLanguage(r.home, 'en');
    assert.equal(existsSync(lockOf(r.home)), false);
  });

  it("a save that fails keeps its own error when the lock's delete is refused too", () => {
    const r = run(refuseDelete('config.json.lock', 1e9), { change: '() => { throw new Error("not valid"); }' });
    assert.equal(r.error, 'not valid');
    assert.equal(r.language, 'en');
  });

  it('a stale lock moved aside but not deletable does not stop the save', () => {
    const r = run(refuseDelete('.stale-', 1e9), { stale: true });
    assert.equal(r.error, null);
    assert.equal(r.language, 'it');
  });

  it('a stale lock that cannot be moved is tried with pauses and given up at the limit', () => {
    const r = run(
      `fs.renameSync = (from, to) => (String(from).endsWith('.lock') ? (refused++, refuse()) : renameSync(from, to));`,
      { stale: true },
    );
    assert.match(r.error ?? '', /another NERV process/);
    assert.ok(r.ms >= 2900 && r.ms < 10_000, `gave up after ${r.ms} ms`);
    assert.ok(r.opens < 400, `${r.opens} tries`);
    assert.equal(r.language, 'en');
  });
});
