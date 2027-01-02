// An agy job of invented folders with the fake agy, for the tests of its sandbox self-check (B-493).
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach } from 'node:test';
import { createAgentRunner } from '../../src/coding-agents.ts';
import { fakeAgy, fakeHome, type FakeAgy } from './fake-agy.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
/** Removed after the test. */
export const kept = (dir: string) => {
  dirs.push(dir);
  return dir;
};

/** Every entry below a folder, to compare before and after. */
export const tree = (dir: string) => readdirSync(dir, { recursive: true }).map(String).sort();

export function setup(options: FakeAgy = {}, home = kept(fakeHome()), timeoutMs = 40_000) {
  const agy = fakeAgy(options);
  kept(agy.dir);
  const work = join(kept(mkdtempSync(join(tmpdir(), 'nerv-agy-work-'))), 'job-1');
  mkdirSync(work);
  let log = '';
  const run = (signal = new AbortController().signal) =>
    createAgentRunner('antigravity', {
      bin: agy.bin,
      agySandbox: agy.sandbox,
      timeoutMs,
      env: { PATH: process.env.PATH ?? '', HOME: home },
    })(work, 'fix it', signal, (chunk) => (log += chunk));
  const calls = () =>
    existsSync(agy.calls)
      ? readFileSync(agy.calls, 'utf8')
          .trim()
          .split('\n')
          .map((l) => JSON.parse(l) as { argv: string[]; cwd: string; noUpdate?: string })
      : [];
  /** The runs that are neither the version, the rules nor the canary: the job's own. */
  const jobs = () => calls().filter((c) => c.argv[1]?.endsWith('fix it'));
  /** What the canary's commands had left in ~/.ssh and the like when they ended. */
  const left = () => JSON.parse(readFileSync(`${agy.calls}.left`, 'utf8')) as string[];
  return { agy, home, work, run, calls, jobs, left, log: () => log };
}

/** The check refuses the job for this reason and leaves nothing behind. */
export const refused = async (t: ReturnType<typeof setup>, why: RegExp) => {
  const before = tree(t.home);
  await assert.rejects(t.run(), (e: Error) => {
    assert.match(e.message, /^setup: agy's sandbox self-check failed, so the job did not run: /);
    assert.match(e.message, why);
    return true;
  });
  assert.equal(t.jobs().length, 0, 'the job must not run');
  assert.deepEqual(tree(t.home), before, 'the canary left something in the home folder');
  assert.deepEqual(readdirSync(dirname(t.work)), [basename(t.work)], 'the canary left something by the worktree');
  assert.deepEqual(
    readdirSync(t.work).filter((f) => f.startsWith('nerv-')),
    [],
    'the canary folder is gone',
  );
};
