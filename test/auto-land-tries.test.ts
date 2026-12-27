// F-191-T22 to F-191-T24: what automatic landing does when a landing does not work out: every run that did not land the
// PR is a try, whatever ended it; after the third the owner is told once; and a CHANGES verdict written while the lander
// runs stops it, for Land and the queues too. The real Lander and landGreenPrs with a stub tool; invented data.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { Lander, type LanderDeps } from '../src/lander.ts';
import { landGreenPrs } from '../src/queue-land.ts';

const dir = mkdtempSync(join(tmpdir(), 'nerv-auto-land-tries-'));
const path = process.env.PATH;
after(() => {
  process.env.PATH = path;
  rmSync(dir, { recursive: true, force: true });
});
// The lander only looks for a gh on its PATH; the stub tool never runs it.
mkdirSync(join(dir, 'bin'));
for (const name of ['gh', 'gh.cmd']) {
  writeFileSync(join(dir, 'bin', name), '');
  chmodSync(join(dir, 'bin', name), 0o755);
}
process.env.PATH = join(dir, 'bin') + delimiter + path;

const sha = (n: number) => String(n).padStart(40, '0');
const SLEEP = 'setInterval(() => {}, 1000);';
let files = 0;

function setup(more: Partial<LanderDeps> = {}) {
  const db = new DatabaseSync(':memory:');
  const notices: string[] = [];
  const tool = join(dir, `tool-${++files}.mjs`);
  const now = { folder: dir, head: sha(7), merged: new Set<number>(), verdict: 'APPROVE' as 'APPROVE' | 'CHANGES' };
  const pr = (number: number, head = sha(number)) => ({
    number,
    state: now.merged.has(number) ? 'MERGED' : 'OPEN',
    isDraft: false,
    isCrossRepository: false,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    headRefOid: head,
    baseRefName: 'main',
    headRefName: `feat/${number}`,
    reviewDecision: '',
    statusCheckRollup: [{ name: 'check', status: 'COMPLETED', conclusion: 'SUCCESS' }],
  });
  const deps: LanderDeps = {
    db,
    checkout: () => now.folder,
    notify: (m) => notices.push(m),
    readPr: (_repo, n) => pr(n, n === 7 ? now.head : undefined),
    autoRefusal: async () => null,
    timeoutMs: 400,
    tool,
    ...more,
  };
  const service = { lander: new Lander(deps) };
  /** One pass of automatic landing over PR 7; the stub lander runs `script`. */
  const pass = async (script: string) => {
    writeFileSync(tool, script);
    const body = `Review verdict: APPROVE\nhead ${now.head}\n\nInvented.`;
    const comments = [{ author: { login: 'voidbrain' }, authorAssociation: 'OWNER', body }];
    const { started } = await landGreenPrs('alpha', {
      lander: service.lander,
      list: async () => [{ ...pr(7, now.head), comments }],
      only: () => true,
    });
    await service.lander.settled('alpha');
    return started;
  };
  const restart = () => {
    service.lander.stop();
    service.lander = new Lander(deps);
    service.lander.resume();
  };
  return { db, notices, tool, now, service, pass, restart };
}

describe('F-191-T22 every run that did not land the PR is a try', () => {
  const timeOut = async (s: ReturnType<typeof setup>) => s.pass(SLEEP);
  const noStart = async (s: ReturnType<typeof setup>) => {
    s.now.folder = join(dir, 'moved-away');
    const started = await s.pass('');
    s.now.folder = dir;
    return started;
  };
  const exit4 = async (s: ReturnType<typeof setup>) => s.pass('process.exit(4);');
  for (const [name, tries] of [
    ['three time-outs', [timeOut, timeOut, timeOut]],
    ['three failed starts', [noStart, noStart, noStart]],
    ['a time-out, a failed start and an exit', [timeOut, noStart, exit4]],
  ] as const)
    it(`${name}: the next pass asks for nothing, a new head starts again, and Land still works`, async () => {
      const s = setup();
      for (const one of tries) assert.deepEqual(await one(s), [7]);
      assert.deepEqual(await exit4(s), []);
      assert.equal(s.service.lander.rows().length, 3);
      s.service.lander.request({ repo: 'alpha', pr: 7, head: s.now.head }, 'one');
      await s.service.lander.settled('alpha');
      assert.equal(s.service.lander.rows().length, 4, 'the owner asked for it himself');
      s.now.head = sha(70);
      assert.deepEqual(await exit4(s), [7]);
    });

  it('a lander the system ended is a try too', { skip: process.platform === 'win32' }, async () => {
    const s = setup();
    for (let i = 0; i < 3; i++) assert.deepEqual(await s.pass("process.kill(process.pid, 'SIGKILL');"), [7]);
    assert.deepEqual(await exit4(s), []);
  });

  it('a wait for another lander, and a PR kept out before a lander started, are not tries', async () => {
    const s = setup();
    for (const code of [10, 10, 10, null, null, null])
      s.db
        .prepare(
          "INSERT INTO landings(repo,pr,head,mode,state,exit_code,reason,requested,updated,asked_by) VALUES('alpha',7,?,'one','not-ready',?,'no review verdict','','','auto')",
        )
        .run(s.now.head, code);
    assert.deepEqual(await exit4(s), [7]);
  });
});

describe('F-191-T23 the owner is told once that automatic landing gave a PR up', () => {
  for (const [language, line] of [
    [
      'en',
      'NERV no longer tries to land alpha#7 by itself: 3 tries did not land it (a PR left the merge queue without merging). Press Land to try again.',
    ],
    [
      'it',
      'NERV non prova più a integrare alpha#7 da solo: 3 tentativi non riusciti (una PR è uscita dalla coda senza essere integrata). Premi Integra per riprovare.',
    ],
  ] as const)
    it(`after the third try, once per head, also after a restart (${language})`, async () => {
      const s = setup({ language: () => language });
      const told = () => s.notices.filter((n) => /by itself|da solo/.test(n));
      for (let i = 0; i < 3; i++) await s.pass('process.exit(4);');
      assert.deepEqual(told(), []);
      for (let i = 0; i < 3; i++) await s.pass('');
      s.restart();
      await s.pass('');
      assert.deepEqual(told(), [line]);
      // his own Land that fails is answered by itself; the same head is not given up twice
      s.service.lander.request({ repo: 'alpha', pr: 7, head: s.now.head }, 'one');
      writeFileSync(s.tool, 'process.exit(4);');
      await s.service.lander.settled('alpha');
      await s.pass('');
      assert.deepEqual(told(), [line]);
      s.now.head = sha(70);
      for (let i = 0; i < 4; i++) await s.pass('process.exit(4);');
      assert.equal(told().length, 2, s.notices.join('\n'));
    });

  it('a PR its landing sent back is said with what brings it back', async () => {
    const s = setup();
    for (let i = 0; i < 3; i++) await s.pass("console.log('#7: broke the train'); process.exit(3);");
    const told = s.notices.filter((n) => n.includes('by itself'));
    assert.deepEqual(told, [
      'NERV no longer tries to land alpha#7 by itself: its landing sent it back (a check failed). Press Land to try again.',
    ]);
  });
});
