// B-493-T21: what agy keeps of a job (its conversation) is closed to every other job: to agy's file tools by a rule,
// to commands by the sandbox, which the self-check sees before each job. Invented folders only.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { agyJobSettings } from '../src/agy-self-check.ts';
import { createAgentRunner } from '../src/coding-agents.ts';
import { fakeAgy, fakeHome, type FakeAgy } from './fixtures/fake-agy.ts';

const roots: string[] = [];
after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

describe('B-493-T21 the conversations agy keeps', { skip: process.platform === 'win32' }, () => {
  it("are closed to a job's file tools by a rule of their own: a write_file rule leaves agy's read tool open", () => {
    const { deny } = JSON.parse(agyJobSettings('/h', '/w')).permissions;
    assert.ok(deny.includes(`read_file(${join('/h', '.gemini/antigravity-cli')})`), deny.join(' '));
  });

  const check = (options: FakeAgy) => {
    const home = fakeHome();
    const kept = ['brain', 'conversations'].map((name) => join(home, '.gemini/antigravity-cli', name));
    for (const folder of kept) mkdirSync(folder);
    const agy = fakeAgy(options);
    const work = mkdtempSync(join(tmpdir(), 'nerv-agy-kept-'));
    roots.push(home, agy.dir, work);
    const run = createAgentRunner('antigravity', {
      bin: agy.bin,
      agySandbox: agy.sandbox,
      timeoutMs: 40_000,
      env: { PATH: process.env.PATH ?? '', HOME: home },
    });
    return { run: () => run(work, 'x', new AbortController().signal), kept };
  };

  it('are tried by the self-check before every job, which leaves nothing there', async () => {
    const t = check({});
    assert.equal((await t.run()).testPassed, true);
    assert.deepEqual(
      t.kept.map((folder) => readdirSync(folder)),
      [[], []],
    );
  });

  it('refuse the job when a command could read or write there', async () => {
    await assert.rejects(check({ leaks: ['read'] }).run(), /could read \S*antigravity-cli\/brain\//);
    for (const name of ['brain', 'conversations'])
      await assert.rejects(
        check({ open: [`antigravity-cli/${name}`] }).run(),
        new RegExp(`could write \\S*antigravity-cli/${name}`),
      );
  });
});
