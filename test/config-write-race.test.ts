// B-422-T01: config.json is changed by more than one NERV process (the service, its child processes, a CLI command),
// each reading the file, changing one key and writing it whole. Two such saves that overlap must both survive. Process A
// is held between its read and its write (its fs.writeFileSync waits for B, at most 2 s); process B saves another key
// meanwhile. Without one lock around every read-modify-write, A's write carries the copy it read and B's key is lost.
// Invented data only.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { initialize } from '../src/config.ts';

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
